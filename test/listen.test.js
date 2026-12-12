// Runs `ethernal listen -l -d <project>` against a mock Ethernal API and checks the contracts it uploads.
const { describe, it, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const CLI = path.join(__dirname, '..', 'bin', 'index.js');
const ADDRESS = '0x00000000000000000000000000000000000000a1';
const workspace = { name: 'local', networkId: 1, rpcServer: 'http://127.0.0.1:1' };

let server, apiRoot, posts, tmpRoot, child, output;

const waitFor = async (condition, what, timeoutMs = 15000) => {
    const start = Date.now();
    while (!condition()) {
        if (Date.now() - start > timeoutMs)
            throw new Error(`Timed out waiting for ${what}. CLI output:\n${output}`);
        await new Promise(resolve => setTimeout(resolve, 50));
    }
};

const startCli = dir => {
    output = '';
    child = spawn(process.execPath, [CLI, 'listen', '-d', dir, '-l'], {
        env: { ...process.env, ETHERNAL_API_ROOT: apiRoot, ETHERNAL_API_TOKEN: 'token' }
    });
    child.stdout.on('data', d => output += d);
    child.stderr.on('data', d => output += d);
};

before(async () => {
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
    apiRoot = `http://127.0.0.1:${server.address().port}`;
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ethernal-cli-test-'));
});

afterEach(() => {
    posts = [];
    if (child) child.kill();
});

after(() => {
    server.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
});

posts = [];

describe('Brownie project', () => {
    it('uploads a deployed contract instead of crashing when dev_deployment_artifacts is not set', async () => {
        const dir = path.join(tmpRoot, 'brownie');
        fs.mkdirSync(path.join(dir, 'build', 'deployments', '1'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'brownie-config.yaml'), 'networks:\n  default: development\n');
        fs.writeFileSync(path.join(dir, 'build', 'deployments', '1', `${ADDRESS}.json`), JSON.stringify({
            contractName: 'Token', abi: [], ast: { exportedSymbols: {} }, deployment: { address: ADDRESS }
        }));

        startCli(dir);
        await waitFor(() => posts.some(p => p.url == `/api/contracts/${ADDRESS}`), 'the contract upload');

        assert.match(output, /Detected Brownie project/);
        assert.match(output, /Notice: If developing locally make sure to set dev_deployment_artifacts/);
        assert.doesNotMatch(output, /ReferenceError/);
        assert.equal(posts.find(p => p.url == `/api/contracts/${ADDRESS}`).body.data.name, 'Token');
    });

    it('does not print the dev_deployment_artifacts notice when it is set', async () => {
        const dir = path.join(tmpRoot, 'brownie-dev');
        fs.mkdirSync(path.join(dir, 'build', 'deployments', '1'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'brownie-config.yaml'), 'dev_deployment_artifacts: true\n');
        fs.writeFileSync(path.join(dir, 'build', 'deployments', '1', `${ADDRESS}.json`), JSON.stringify({
            contractName: 'Token', abi: [], ast: { exportedSymbols: {} }, deployment: { address: ADDRESS }
        }));

        startCli(dir);
        await waitFor(() => posts.some(p => p.url == `/api/contracts/${ADDRESS}`), 'the contract upload');

        assert.doesNotMatch(output, /Notice: If developing locally/);
    });
});

describe('Foundry project', () => {
    it('uploads a contract once when its broadcast file is rewritten with the same address', async () => {
        const dir = path.join(tmpRoot, 'foundry');
        const broadcast = path.join(dir, 'broadcast', 'Deploy.s.sol', '31337', 'run-latest.json');
        fs.mkdirSync(path.dirname(broadcast), { recursive: true });
        fs.mkdirSync(path.join(dir, 'cache'), { recursive: true });
        fs.mkdirSync(path.join(dir, 'out', 'Token.sol'), { recursive: true });
        fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'foundry.toml'), '[profile.default]\n');
        fs.writeFileSync(path.join(dir, 'src', 'Token.sol'), 'contract Token {}');
        fs.writeFileSync(path.join(dir, 'out', 'Token.sol', 'Token.json'), JSON.stringify({ abi: [], ast: { exportedSymbols: {} } }));
        fs.writeFileSync(path.join(dir, 'cache', 'solidity-files-cache.json'), JSON.stringify({
            files: { 'src/Token.sol': { artifacts: { Token: { '0.8.0': 'Token.sol/Token.json' } } } }
        }));
        const write = () => fs.writeFileSync(broadcast, JSON.stringify({
            transactions: [{ contractName: 'Token', contractAddress: ADDRESS }]
        }));
        write();

        startCli(dir);
        await waitFor(() => posts.some(p => p.url == `/api/contracts/${ADDRESS}`), 'the first upload');

        write();
        await waitFor(() => output.split('Getting artifacts for').length > 2, 'the rewritten file to be read');
        await new Promise(resolve => setTimeout(resolve, 500));

        assert.equal(posts.filter(p => p.url == `/api/contracts/${ADDRESS}`).length, 1);
    });
});
