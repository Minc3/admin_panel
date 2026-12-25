import { defineEventHandler } from 'h3';
import {
  assertSameOrigin,
  clearSessionCookie,
  revokeSessionFromEvent,
} from '../utils/auth';

export default defineEventHandler((event) => {
  assertSameOrigin(event);
  revokeSessionFromEvent(event);
  clearSessionCookie(event);

  return {
    statusCode: 200,
  };
});
