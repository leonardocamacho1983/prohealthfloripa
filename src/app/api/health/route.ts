import { CHAT_PIPELINE_VERSION, currentChatDeployment } from "@/lib/chat-core/pipeline";

export function GET() {
  return Response.json({
    status: "ok",
    chatPipeline: CHAT_PIPELINE_VERSION,
    deployment: currentChatDeployment(),
  });
}
