import { createError, getHeader, setHeader, type H3Event } from 'h3';

export const MAX_JSON_BODY_BYTES = 8 * 1024;

function isJsonContentType(contentType: string | undefined): boolean {
  if (!contentType) {
    return false;
  }
  const mediaType = contentType.split(';')[0]?.trim().toLowerCase();
  return mediaType === 'application/json';
}

function readBoundedBody(event: H3Event, maxBytes: number): Promise<Buffer> {
  const req = event.node.req;

  return new Promise<Buffer>((resolve, reject) => {
    if (req.destroyed || req.readableAborted) {
      reject(
        createError({
          statusCode: 400,
          statusMessage: 'Invalid request body',
        })
      );
      return;
    }

    if (req.readableEnded) {
      resolve(Buffer.alloc(0));
      return;
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const cleanup = () => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.off('aborted', onAborted);
      req.off('close', onClose);
    };

    const fail = (err: unknown) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(err);
    };

    const onData = (chunk: Buffer | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buffer.length;
      if (totalBytes > maxBytes) {
        // Pause rather than destroying the socket so h3 can flush the 413 response,
        // and instruct Node to close the connection immediately afterward.
        req.pause();
        setHeader(event, 'Connection', 'close');
        fail(
          createError({
            statusCode: 413,
            statusMessage: 'Payload Too Large',
          })
        );
        return;
      }
      chunks.push(buffer);
    };

    const onEnd = () => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolve(Buffer.concat(chunks, totalBytes));
    };

    const onError = () => {
      fail(
        createError({
          statusCode: 400,
          statusMessage: 'Invalid request body',
        })
      );
    };

    const onAborted = () => {
      fail(
        createError({
          statusCode: 400,
          statusMessage: 'Invalid request body',
        })
      );
    };

    const onClose = () => {
      if (!req.readableEnded) {
        fail(
          createError({
            statusCode: 400,
            statusMessage: 'Invalid request body',
          })
        );
      }
    };

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', onAborted);
    req.on('close', onClose);
  });
}

export async function readJsonBody(
  event: H3Event,
  maxBytes = MAX_JSON_BODY_BYTES
): Promise<unknown> {
  const contentType = getHeader(event, 'content-type');
  if (!isJsonContentType(contentType)) {
    throw createError({
      statusCode: 415,
      statusMessage: 'Unsupported Media Type',
    });
  }

  const contentLengthHeader = getHeader(event, 'content-length');
  if (contentLengthHeader !== undefined) {
    const declaredLength = Number(contentLengthHeader);
    if (!Number.isFinite(declaredLength) || declaredLength < 0) {
      throw createError({
        statusCode: 400,
        statusMessage: 'Invalid Content-Length',
      });
    }
    if (declaredLength > maxBytes) {
      setHeader(event, 'Connection', 'close');
      throw createError({
        statusCode: 413,
        statusMessage: 'Payload Too Large',
      });
    }
  }

  const bodyBuffer = await readBoundedBody(event, maxBytes);
  if (bodyBuffer.length === 0) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Invalid request body',
    });
  }

  try {
    return JSON.parse(bodyBuffer.toString('utf8')) as unknown;
  } catch {
    throw createError({
      statusCode: 400,
      statusMessage: 'Invalid request body',
    });
  }
}
