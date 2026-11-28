let winston;
try {
  winston = require('winston');
} catch (e) {
  winston = null;
}

const level = process.env.LOG_LEVEL || 'info';

let logger;

if (winston) {
  logger = winston.createLogger({
    level,
    format: winston.format.combine(
      winston.format.timestamp(),
      winston.format.json()
    ),
    transports: [new winston.transports.Console()],
  });
} else {
  logger = {
    info: (msg, meta) => console.log(JSON.stringify({ level: 'info', message: msg, ...meta, timestamp: new Date().toISOString() })),
    error: (msg, meta) => console.error(JSON.stringify({ level: 'error', message: msg, ...meta, timestamp: new Date().toISOString() })),
    warn: (msg, meta) => console.warn(JSON.stringify({ level: 'warn', message: msg, ...meta, timestamp: new Date().toISOString() })),
    debug: (msg, meta) => console.debug(JSON.stringify({ level: 'debug', message: msg, ...meta, timestamp: new Date().toISOString() })),
  };
}

module.exports = logger;
