import { defineEventHandler } from 'h3';
import { requireSession } from '../utils/auth';

export default defineEventHandler((event) => {
  const session = requireSession(event);

  return {
    statusCode: 200,
    username: session.username,
  };
});
