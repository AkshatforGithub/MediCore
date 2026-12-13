import pino from 'pino';
import { config } from '../config.js';

export const logger = pino({
  level: config.logLevel,
  redact: {
    paths: ['req.headers.authorization', 'req.headers.cookie', '*.phone', '*.email', '*.dateOfBirth'],
    censor: '[redacted]',
  },
});
