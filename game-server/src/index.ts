import { Server } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';
import { PongRoom } from './rooms/PongRoom.ts';

const port = Number(process.env.PORT ?? 2567);

const server = new Server({
	transport: new WebSocketTransport()
});

server.define('pong', PongRoom);

await server.listen(port);
console.log(`Game server listening on ws://localhost:${port}`);
