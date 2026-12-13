import { readFileSync, writeFileSync } from 'node:fs';

const workers = [
  'static/js/nbstore-0.27.4.worker.js',
  'static/mobile/js/nbstore-0.27.4.worker.js',
];

// Match the self-hosted transport selector compiled from nbstore/src/impls/cloud/socket.ts.
// Vercel routes WebSocket connections as a unit. Socket.IO's initial polling
// requests can reach separate instances, which cannot share an Engine.IO session.
const transportSelector = /transports:[$\w]+\?\["polling","websocket"\]:\["websocket"\]/g;

for (const worker of workers) {
  const contents = readFileSync(worker, 'utf8');
  if (Array.from(contents.matchAll(transportSelector)).length !== 1) {
    throw new Error(`Unexpected Socket.IO transport selector in ${worker}`);
  }

  writeFileSync(worker, contents.replace(transportSelector, 'transports:["websocket"]'));
}
