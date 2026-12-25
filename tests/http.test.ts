import { createEvent } from 'h3';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { describe, expect, it } from 'vitest';
import { readJsonBody } from '../server/utils/http';

function makeBodyEvent(
  body: string | null,
  headers: Record<string, string> = {}
) {
  const socket = new Socket();
  const req = new IncomingMessage(socket);
  req.method = 'POST';
  req.url = '/api/test';
  req.headers = headers;
  if (body !== null) {
    const buf = Buffer.from(body, 'utf8');
    if (!('content-length' in headers) && !('transfer-encoding' in headers)) {
      req.headers['content-length'] = String(buf.length);
    }
    req.push(buf);
    req.push(null);
  }
  const res = new ServerResponse(req);
  return { event: createEvent(req, res), req, res };
}

describe('server/utils/http', () => {
  it('parses valid JSON with application/json content-type', async () => {
    const { event } = makeBodyEvent(JSON.stringify({ ok: true }), {
      'content-type': 'application/json; charset=utf-8',
    });
    expect(await readJsonBody(event)).toEqual({ ok: true });
  });

  it('rejects non-JSON Content-Type with 415', async () => {
    const { event } = makeBodyEvent('a=1&b=2', {
      'content-type': 'application/x-www-form-urlencoded',
    });
    await expect(readJsonBody(event)).rejects.toMatchObject({
      statusCode: 415,
    });
  });

  it('rejects oversized Content-Length and oversized streamed bodies with 413 without destroying socket', async () => {
    const { event: declaredBig, res: declaredRes } = makeBodyEvent('{"a":1}', {
      'content-type': 'application/json',
      'content-length': '100000',
    });
    await expect(readJsonBody(declaredBig, 64)).rejects.toMatchObject({
      statusCode: 413,
    });
    expect(declaredRes.getHeader('connection')).toBe('close');

    const socket = new Socket();
    const chunkedReq = new IncomingMessage(socket);
    chunkedReq.method = 'POST';
    chunkedReq.url = '/api/test';
    chunkedReq.headers = {
      'content-type': 'application/json',
      'transfer-encoding': 'chunked',
    };
    const chunkedRes = new ServerResponse(chunkedReq);
    const chunkedBig = createEvent(chunkedReq, chunkedRes);
    const chunkedPromise = readJsonBody(chunkedBig, 64);
    // Emit an oversized chunk while the stream is still incomplete (no EOF yet).
    chunkedReq.push(Buffer.from(JSON.stringify({ data: 'x'.repeat(200) })));

    await expect(chunkedPromise).rejects.toMatchObject({
      statusCode: 413,
    });
    expect(chunkedReq.destroyed).toBe(false);
    expect(chunkedRes.getHeader('connection')).toBe('close');
  });

  it('rejects mid-body client aborts with 400 instead of hanging', async () => {
    const socket = new Socket();
    const req = new IncomingMessage(socket);
    req.method = 'POST';
    req.url = '/api/test';
    req.headers = {
      'content-type': 'application/json',
      'transfer-encoding': 'chunked',
    };
    const event = createEvent(req, new ServerResponse(req));

    const promise = readJsonBody(event);
    req.emit('data', Buffer.from('{"partial":'));
    req.emit('aborted');

    await expect(promise).rejects.toMatchObject({ statusCode: 400 });
  });

  it('rejects pre-destroyed and pre-ended streams with 400 instead of hanging', async () => {
    const socket1 = new Socket();
    const destroyedReq = new IncomingMessage(socket1);
    destroyedReq.method = 'POST';
    destroyedReq.url = '/api/test';
    destroyedReq.headers = { 'content-type': 'application/json' };
    destroyedReq.destroy();
    await expect(
      readJsonBody(createEvent(destroyedReq, new ServerResponse(destroyedReq)))
    ).rejects.toMatchObject({ statusCode: 400 });

    const socket2 = new Socket();
    const endedReq = new IncomingMessage(socket2);
    endedReq.method = 'POST';
    endedReq.url = '/api/test';
    endedReq.headers = { 'content-type': 'application/json' };
    endedReq.push(null);
    endedReq.resume();
    await new Promise<void>((resolve) => endedReq.once('end', resolve));

    await expect(
      readJsonBody(createEvent(endedReq, new ServerResponse(endedReq)))
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it('rejects empty or malformed JSON with 400', async () => {
    const { event: malformed } = makeBodyEvent('{bad', {
      'content-type': 'application/json',
    });
    await expect(readJsonBody(malformed)).rejects.toMatchObject({
      statusCode: 400,
    });

    const { event: empty } = makeBodyEvent('', {
      'content-type': 'application/json',
    });
    await expect(readJsonBody(empty)).rejects.toMatchObject({
      statusCode: 400,
    });
  });
});
