const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const ethers = require('ethers');
const { parseCallTrace, isTraceUnsupportedError } = require('../tracer');

const [A, B, C, D, E, F] = ['a1', 'b2', 'c3', 'd4', 'e5', 'f6'].map(s => `0x${s.padStart(40, '0')}`);

// Shape returned by debug_traceTransaction with { tracer: 'callTracer' } (Anvil, Geth)
const root = calls => ({ type: 'CALL', from: A, to: B, value: '0x0', input: '0x', output: '0x', calls });
const provider = { getCode: async address => address == C ? '0xabcd' : '0x' };

describe('parseCallTrace', () => {
    it('flattens nested calls, excluding the root call, with their depth', async () => {
        const result = await parseCallTrace({
            ...root([
                {
                    type: 'STATICCALL', from: B, to: C.toUpperCase().replace('0X', '0x'), input: '0xaa', output: '0x01',
                    calls: [{ type: 'DELEGATECALL', from: C, to: D, input: '0xbb', output: '0x' }]
                },
                { type: 'CALL', from: B, to: E, value: '0xde0b6b3a7640000', input: '0x', output: '0x' },
                { type: 'CREATE', from: B, to: F, value: '0x0', input: '0x6080', output: '0x6001' }
            ]),
            input: '0x1234'
        }, provider);

        assert.deepEqual(result, [
            { op: 'STATICCALL', address: C, value: null, input: '0xaa', returnData: '0x01', depth: 1, contractHashedBytecode: ethers.utils.keccak256('0xabcd') },
            { op: 'DELEGATECALL', address: D, value: null, input: '0xbb', returnData: '0x', depth: 2, contractHashedBytecode: null },
            { op: 'CALL', address: E, value: '1000000000000000000', input: '0x', returnData: '0x', depth: 1, contractHashedBytecode: null },
            { op: 'CREATE', address: F, value: null, input: '0x6080', returnData: '0x6001', depth: 1, contractHashedBytecode: null }
        ]);
    });

    it('returns an empty list when the transaction made no sub-calls', async () => {
        assert.deepEqual(await parseCallTrace(root(undefined), provider), []);
    });

    it('reports the value of a successful call', async () => {
        const result = await parseCallTrace(root([{ type: 'CALL', from: B, to: E, value: '0x64', input: '0x', output: '0x' }]), provider);
        assert.deepEqual(result.map(s => s.value), ['100']);
    });

    it('keeps a reverted call, with its revert data, but not its value', async () => {
        const result = await parseCallTrace(root([
            { type: 'CALL', from: B, to: E, value: '0x64', input: '0x', output: '0x08c379a0', error: 'execution reverted' }
        ]), provider);

        assert.deepEqual(result, [
            { op: 'CALL', address: E, value: null, input: '0x', returnData: '0x08c379a0', depth: 1, contractHashedBytecode: null }
        ]);
    });

    it('drops the value of every call under a reverted call, but not of its siblings', async () => {
        const result = await parseCallTrace(root([
            {
                type: 'CALL', from: B, to: C, value: '0x0', input: '0x', output: '0x', error: 'execution reverted',
                calls: [{
                    type: 'CALL', from: C, to: D, value: '0x64', input: '0x', output: '0x',
                    calls: [{ type: 'CALL', from: D, to: E, value: '0x1', input: '0x', output: '0x' }]
                }]
            },
            { type: 'CALL', from: B, to: F, value: '0x2', input: '0x', output: '0x' }
        ]), provider);

        assert.deepEqual(result.map(s => [s.address, s.depth, s.value]), [[C, 1, null], [D, 2, null], [E, 3, null], [F, 1, '2']]);
    });

    it('reports no value at all when the whole transaction failed', async () => {
        const result = await parseCallTrace({
            ...root([{ type: 'CALL', from: B, to: E, value: '0x64', input: '0x', output: '0x' }]),
            error: 'execution reverted'
        }, provider);

        assert.deepEqual(result.map(s => s.value), [null]);
    });

    it('does not report the value a delegate call inherits from its caller, but keeps the real calls made under it', async () => {
        const result = await parseCallTrace(root([
            {
                type: 'DELEGATECALL', from: B, to: C, value: '0xde0b6b3a7640000', input: '0x', output: '0x',
                calls: [{ type: 'CALL', from: B, to: D, value: '0x5', input: '0x', output: '0x' }]
            }
        ]), provider);

        assert.deepEqual(result.map(s => [s.op, s.value]), [['DELEGATECALL', null], ['CALL', '5']]);
    });

    it('does not report a value on a static call', async () => {
        const result = await parseCallTrace(root([{ type: 'STATICCALL', from: B, to: C, value: '0x64', input: '0x', output: '0x' }]), provider);
        assert.deepEqual(result.map(s => s.value), [null]);
    });

    it('skips a failed CREATE that has no resulting address', async () => {
        const result = await parseCallTrace(root([{ type: 'CREATE', from: B, input: '0x6080', output: '0x', error: 'out of gas' }]), provider);
        assert.deepEqual(result, []);
    });

    it('keeps every step, with a null bytecode hash, when fetching a bytecode fails', async () => {
        const failing = { getCode: async address => { if (address == C) throw new Error('boom'); return '0xabcd'; } };
        const result = await parseCallTrace(root([
            { type: 'CALL', from: B, to: C, value: '0x1', input: '0x', output: '0x' },
            { type: 'CALL', from: B, to: D, value: '0x0', input: '0x', output: '0x' }
        ]), failing);

        assert.deepEqual(result.map(s => [s.address, s.value, s.contractHashedBytecode]), [
            [C, '1', null],
            [D, null, ethers.utils.keccak256('0xabcd')]
        ]);
    });

    it('does not wait forever for a bytecode that never comes', async (t) => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const hanging = { getCode: () => new Promise(() => {}) };

        const pending = parseCallTrace(root([{ type: 'CALL', from: B, to: C, value: '0x1', input: '0x', output: '0x' }]), hanging);
        // Let the parser reach the timer, then run it out
        await new Promise(resolve => setImmediate(resolve));
        t.mock.timers.tick(3000);

        assert.deepEqual((await pending).map(s => [s.value, s.contractHashedBytecode]), [['1', null]]);
    });
});

describe('isTraceUnsupportedError', () => {
    it('recognises a missing method, however the error is wrapped', () => {
        assert.equal(isTraceUnsupportedError({ code: -32601 }), true);
        assert.equal(isTraceUnsupportedError({ code: 'SERVER_ERROR', error: { code: -32601 } }), true);
        assert.equal(isTraceUnsupportedError({ error: { code: '-32601' } }), true);
    });

    it('recognises a node that has no callTracer or no debug API', () => {
        assert.equal(isTraceUnsupportedError(new Error('the method debug_traceTransaction does not exist/is not available')), true);
        assert.equal(isTraceUnsupportedError(new Error('unknown tracer: callTracer')), true);
        assert.equal(isTraceUnsupportedError({ message: 'x', error: { message: 'tracer callTracer not found' } }), true);
    });

    it('treats temporary failures as retryable', () => {
        assert.equal(isTraceUnsupportedError(new Error('timeout')), false);
        assert.equal(isTraceUnsupportedError(new Error('transaction not found')), false);
        assert.equal(isTraceUnsupportedError({ code: -32000, message: 'execution timeout' }), false);
        assert.equal(isTraceUnsupportedError(undefined), false);
    });
});
