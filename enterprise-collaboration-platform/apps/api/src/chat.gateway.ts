import { ConnectedSocket, MessageBody, OnGatewayConnection, OnGatewayDisconnect, SubscribeMessage, WebSocketGateway, WebSocketServer } from "@nestjs/websockets";
import { UnauthorizedException } from "@nestjs/common";
import { Server, Socket } from "socket.io";
import { createHash } from "crypto";
import { PrismaService } from "./prisma.service";

@WebSocketGateway({ namespace: "/chat", cors: { origin: (origin, callback) => { const allowed = (process.env.WEB_ORIGIN ?? "http://localhost:3000,http://localhost").split(",").map(x => x.trim()); if (!origin || allowed.includes(origin)) callback(null, true); else callback(new Error("Origin not allowed")); }, credentials: true } })
export class ChatGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer() server: Server;
  constructor(private readonly db: PrismaService) {}
  private hash(v: string) { return createHash("sha256").update(v).digest("hex"); }
  async handleConnection(client: Socket) {
    try {
      const cookie = String(client.handshake.headers.cookie ?? "").split(";").map(x => x.trim()).find(x => x.startsWith("ecp_session="));
      const token = cookie?.slice("ecp_session=".length);
      if (!token) throw new UnauthorizedException();
      const session = await this.db.session.findUnique({ where: { tokenHash: this.hash(token) }, include: { user: true } });
      if (!session || session.expiresAt < new Date() || session.user.status !== "APPROVED") throw new UnauthorizedException();
      client.data.userId = session.userId.toString();
    } catch { client.disconnect(true); }
  }
  handleDisconnect(_client: Socket) {}
  @SubscribeMessage("room:join")
  async join(@ConnectedSocket() client: Socket, @MessageBody() body: { roomId: string }) {
    const userId = BigInt(client.data.userId);
    const roomId = BigInt(body.roomId);
    const member = await this.db.chatMember.findUnique({ where: { roomId_userId: { roomId, userId } } });
    if (!member) return { ok: false, message: "채팅방 참여자가 아닙니다." };
    await client.join(`room:${body.roomId}`);
    await this.db.chatMember.update({ where: { roomId_userId: { roomId, userId } }, data: { lastReadAt: new Date() } });
    await this.db.auditLog.create({ data: { actorUserId: userId, action: "CHAT_ROOM_JOIN", targetType: "chat_room", targetId: body.roomId, ipAddress: client.handshake.address, requestData: { transport: "websocket" } } });
    return { ok: true, roomId: body.roomId };
  }
  @SubscribeMessage("message:send")
  async send(@ConnectedSocket() client: Socket, @MessageBody() body: { roomId: string; content: string }) {
    const userId = BigInt(client.data.userId);
    const roomId = BigInt(body.roomId);
    const member = await this.db.chatMember.findUnique({ where: { roomId_userId: { roomId, userId } } });
    if (!member || !body.content?.trim()) return { ok: false, message: "메시지를 전송할 수 없습니다." };
    const message = await this.db.chatMessage.create({ data: { roomId, senderId: userId, content: body.content.trim() }, include: { sender: { select: { id: true, displayName: true } } } });
    const payload = { ...message, id: message.id.toString(), roomId: message.roomId.toString(), senderId: message.senderId.toString() };
    this.server.to(`room:${body.roomId}`).emit("message:new", payload);
    await this.db.auditLog.create({ data: { actorUserId: userId, action: "CHAT_MESSAGE_CREATE", targetType: "chat_message", targetId: String(message.id), requestData: { transport: "websocket", roomId: body.roomId } } });
    return { ok: true, message: payload };
  }
}