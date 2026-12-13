// End to end: `ethernal listen` against a real Anvil node and a mock Ethernal API. Skipped when `anvil` isn't installed.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const ethers = require('ethers');
const solc = require('solc');

const CLI = path.join(__dirname, '..', 'bin', 'index.js');
const PORT = 18545;
const RPC = `http://127.0.0.1:${PORT}`;
const hasAnvil = spawnSync('anvil', ['--version']).status === 0;

const SOURCE = `
pragma solidity 0.8.13;
contract Reverter { fallback() external payable { revert("no"); } }
contract Forwarder {
    // Sub-call that moves value, its failure doesn't fail the transaction
    function forward(address payable to) external payable { to.call{value: msg.value}(""); }
}`;

const compile = () => {
    const out = JSON.parse(solc.compile(JSON.stringify({
        language: 'Solidity',
        sources: { 'T.sol': { content: SOURCE } },
        settings: { outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } } }
    })));
    if (out.errors && out.errors.some(e => e.severity == 'error'))
        throw new Error(out.errors.map(e => e.formattedMessage).join('\n'));
    return out.contracts['T.sol'];
};

const waitFor = async (condition, what, timeoutMs = 30000) => {
    const start = Date.now();
    while (!condition()) {
        if (Date.now() - start > timeoutMs)
            throw new Error(`Timed out waiting for ${what}`);
        await new Promise(resolve => setTimeout(resolve, 100));
    }
};

describe('ethernal listen on Anvil', { skip: !hasAnvil && 'anvil is not installed' }, () => {
    let posts = [], anvil, server, cli, forwarder, reverter, signer, eoa;

    before(async () => {
        anvil = spawn('anvil', ['--port', String(PORT)]);
        const provider = new ethers.providers.JsonRpcProvider(RPC);
        anvil.stdout.on('data', d => anvil.ready = anvil.ready || d.toString().includes('Listening on'));
        await waitFor(() => anvil.ready, 'anvil to start');
        signer = provider.getSigner(0);
        eoa = ethers.Wallet.createRandom().address.toLowerCase();

        const contracts = compile();
        const deploy = async name => {
            const factory = new ethers.ContractFactory(contracts[name].abi, contracts[name].evm.bytecode.object, signer);
            const contract = await factory.deploy();
            await contract.deployed();
            return contract;
        };
        forwarder = await deploy('Forwarder');
        reverter = await deploy('Reverter');

        const workspace = { name: 'local', networkId: 31337, rpcServer: RPC, tracing: 'hardhat' };
        server = http.createServer((req, res) => {
            let body = '';
            req.on('data', d => body += d);
            req.on('end', () => {
                if (req.method == 'POST')
                    posts.push({ url: req.url, body: JSON.parse(body) });
                res.setHeader('content-type', 'application/json');
                res.end(JSON.stringify(req.url == '/api/users/me' ? { email: 'a@b.c', workspaces: [workspace], currentWorkspace: workspace } : {}));
            });
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

        cli = spawn(process.execPath, [CLI, 'listen'], {
            env: { ...process.env, ETHERNAL_API_ROOT: `http://127.0.0.1:${server.address().port}`, ETHERNAL_API_TOKEN: 'token' }
        });
        cli.output = '';
        cli.stdout.on('data', d => cli.output += d);
        cli.stderr.on('data', d => cli.output += d);
        await waitFor(() => cli.output.includes('Using workspace'), 'the CLI to start');
    });

    beforeEach(() => { posts = []; });

    after(() => {
        if (cli) cli.kill();
        if (anvil) anvil.kill();
        if (server) server.close();
    });

    const traceFor = async tx => {
        await waitFor(() => posts.some(p => p.url == `/api/transactions/${tx.hash}/trace`), `the trace of ${tx.hash}\n${cli.output}`);
        return posts.find(p => p.url == `/api/transactions/${tx.hash}/trace`).body.data.steps;
    };

    it('posts the internal call of a transaction, with its value', async () => {
        const tx = await forwarder.forward(eoa, { value: 5 });

        const steps = await traceFor(tx);

        assert.equal(steps.length, 1);
        assert.deepEqual({ op: steps[0].op, address: steps[0].address, value: steps[0].value, depth: steps[0].depth },
            { op: 'CALL', address: eoa, value: '5', depth: 1 });
    });

    it('posts a reverted internal call without a value', async () => {
        const tx = await forwarder.forward(reverter.address, { value: 7 });

        const steps = await traceFor(tx);

        assert.equal(steps.length, 1);
        assert.deepEqual({ address: steps[0].address, value: steps[0].value }, { address: reverter.address.toLowerCase(), value: null });
        assert.ok(steps[0].contractHashedBytecode);
    });
});
