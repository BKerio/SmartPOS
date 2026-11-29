import type { Server as HttpServer } from 'http';
import { Server } from 'socket.io';

export function createSocketServer(httpServer: HttpServer, allowedOrigins: string[]): Server {
  const io = new Server(httpServer, {
    // Under /api so it goes through the same nginx route as the API. At the default /socket.io/ nginx
    // served the website instead, so live updates never connected in production.
    path: process.env.SOCKET_PATH || '/api/socket.io',
    cors: {
      origin: allowedOrigins,
      methods: ['GET', 'POST'],
    },
  });

  io.on('connection', (socket) => {
    console.log('Socket connected:', socket.id);

    socket.on('join_checkout', ({ checkoutRequestId }: { checkoutRequestId: string }) => {
      if (checkoutRequestId) {
        socket.join(checkoutRequestId);
        console.log(`Socket ${socket.id} joined room ${checkoutRequestId}`);
      }
    });

    socket.on('join_kopokopo', ({ location }: { location: string }) => {
      if (location) {
        socket.join(location);
        console.log(`Socket ${socket.id} joined kopokopo room ${location}`);
      }
    });

    socket.on('disconnect', (reason: string) => {
      console.log('Socket disconnected:', socket.id, reason);
    });
  });

  return io;
}
