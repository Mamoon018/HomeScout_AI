"""WebSockets have their own authentication and error boundary; HTTP is unchanged."""

from fastapi import APIRouter, WebSocket

router = APIRouter()


@router.websocket("/api/apartment-search/ui-agent-action")
async def ui_agent_action_socket(socket: WebSocket):
    channel = getattr(socket.app.state, "ui_agent_action_channel", None)
    if channel is None:
        await socket.close(code=1013)
        return
    await channel.serve(socket)
