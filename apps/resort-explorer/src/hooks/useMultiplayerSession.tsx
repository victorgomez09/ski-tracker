import { useCallback, useEffect, useRef, useState } from 'react';
import type { SceneManager } from '../engine/SceneManager';
import type { PeerSummary } from '../engine/MultiplayerManager';
import { RESORT_EXPLORER_API_BASE_URL } from '../engine/ResortDataService';

export interface MultiplayerAuth {
  apiBaseUrl: string;
  token: string;
  playerName?: string;
}

export interface RoomInvite {
  room_id: string;
  resort_id: string;
  resort_name?: string;
  from_user_name: string;
}

export interface FriendItem {
  id: string;
  name: string;
}

export function useMultiplayerSession(
  sceneRef: React.RefObject<SceneManager | null>,
  modalOpen: boolean
) {
  const [auth, setAuthState] = useState<MultiplayerAuth | null>(null);
  const authRef = useRef<MultiplayerAuth | null>(null);

  const [roomId, setRoomId] = useState<string | null>(null);
  const [peers, setPeers] = useState<PeerSummary[]>([]);
  const [invites, setInvites] = useState<RoomInvite[]>([]);
  const [friends, setFriends] = useState<FriendItem[]>([]);
  const [invitedIds, setInvitedIds] = useState<Record<string, boolean>>({});
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const setAuth = useCallback((next: MultiplayerAuth | null) => {
    authRef.current = next;
    setAuthState(next);
  }, []);

  const apiFetch = useCallback(async (path: string, init?: RequestInit) => {
    const currentAuth = authRef.current;
    if (!currentAuth) throw new Error('Sin autenticación');

    const res = await fetch(`${currentAuth.apiBaseUrl}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${currentAuth.token}`,
        ...(init?.headers || {}),
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }, []);

  const refreshState = useCallback(async () => {
    const manager = sceneRef.current;
    if (manager) {
      setPeers(manager.getMultiplayerPeers());
      setRoomId(manager.getMultiplayerRoomId());
    }

    if (!authRef.current) {
      setInvites([]);
      setFriends([]);
      return;
    }

    // Invitaciones pendientes
    try {
      const invData = await apiFetch('/api/v1/explorer/invites');
      const list = Array.isArray(invData) ? invData : invData?.data || [];
      setInvites(list);
    } catch {
      setInvites([]);
    }

    // Lista de amigos de Ski Tracker
    try {
      const frData = await apiFetch('/api/v1/friends');
      const raw = Array.isArray(frData) ? frData : frData?.data || [];
      const normalized: FriendItem[] = raw.map((f: any) => {
        const friend = f.friend || f.requester || f.addressee || f;
        return {
          id: friend.id || f.friend_id || f.addressee_id || '',
          name: friend.display_name || friend.email || 'Amigo',
        };
      });
      setFriends(normalized.filter((f) => Boolean(f.id)));
    } catch {
      setFriends([]);
    }
  }, [apiFetch, sceneRef]);

  // Refrescar al abrir el modal y hacer polling ligero de peers mientras esté abierto
  useEffect(() => {
    if (!modalOpen) return;
    refreshState();

    const id = window.setInterval(() => {
      const manager = sceneRef.current;
      if (!manager) return;
      setPeers(manager.getMultiplayerPeers());
      setRoomId(manager.getMultiplayerRoomId());
    }, 600);

    return () => window.clearInterval(id);
  }, [modalOpen, refreshState, sceneRef]);

  const createRoom = useCallback(async () => {
    const manager = sceneRef.current;
    const currentAuth = authRef.current;
    if (!manager) return;

    if (!currentAuth) {
      setStatusMessage('⚠️ Inicia sesión desde la app Ski Tracker');
      return;
    }

    try {
      setStatusMessage('⏳ Creando sala...');
      const resort = manager.getActiveResortInfo();
      const created = await apiFetch('/api/v1/explorer/rooms', {
        method: 'POST',
        body: JSON.stringify({ resort_id: resort.id, resort_name: resort.name }),
      });
      const createdId: string | undefined = created.room_id || created.data?.room_id;

      if (createdId) {
        manager.connectMultiplayer({ ...currentAuth, roomId: createdId, resortId: resort.id });
        setStatusMessage(null);
        await refreshState();
      } else {
        setStatusMessage('⚠️ Respuesta inesperada del servidor');
      }
    } catch (err) {
      setStatusMessage(`⚠️ Error creando sala (${err instanceof Error ? err.message : 'red'})`);
    }
  }, [apiFetch, refreshState, sceneRef]);

  const joinRoomByCode = useCallback(
    (code: string, fallbackPlayerName?: string) => {
      const manager = sceneRef.current;
      const cleanCode = code.trim();
      if (!manager || !cleanCode) return;

      const currentAuth = authRef.current;
      const resortId = manager.getActiveResortInfo().id;

      if (currentAuth) {
        manager.connectMultiplayer({ ...currentAuth, roomId: cleanCode, resortId });
      } else {
        // Fallback si permites conexión manual sin token
        manager.connectMultiplayer({
          apiBaseUrl: RESORT_EXPLORER_API_BASE_URL,
          token: '',
          roomId: cleanCode,
          resortId,
          playerName: fallbackPlayerName,
        });
      }
      setStatusMessage(null);
      refreshState();
    },
    [refreshState, sceneRef]
  );

  const joinInvite = useCallback(
    (invite: RoomInvite) => {
      const manager = sceneRef.current;
      const currentAuth = authRef.current;
      if (!manager || !currentAuth) return;

      manager.connectMultiplayer({
        ...currentAuth,
        roomId: invite.room_id,
        resortId: invite.resort_id || manager.getActiveResortInfo().id,
      });
      refreshState();
    },
    [refreshState, sceneRef]
  );

  const inviteFriend = useCallback(
    async (toUserId: string) => {
      const manager = sceneRef.current;
      const currentAuth = authRef.current;
      if (!manager || !currentAuth || !toUserId) return;

      let activeRoomId = manager.getMultiplayerRoomId();
      const resort = manager.getActiveResortInfo();

      if (!activeRoomId) {
        const created = await apiFetch('/api/v1/explorer/rooms', {
          method: 'POST',
          body: JSON.stringify({ resort_id: resort.id, resort_name: resort.name }),
        });
        activeRoomId = created.room_id || created.data?.room_id || null;
        if (activeRoomId) {
          manager.connectMultiplayer({ ...currentAuth, roomId: activeRoomId, resortId: resort.id });
        }
      }

      if (activeRoomId) {
        await apiFetch(`/api/v1/explorer/rooms/${encodeURIComponent(activeRoomId)}/invite`, {
          method: 'POST',
          body: JSON.stringify({
            to_user_id: toUserId,
            resort_id: resort.id,
            resort_name: resort.name,
          }),
        });
        setInvitedIds((prev) => ({ ...prev, [toUserId]: true }));
        await refreshState();
      }
    },
    [apiFetch, refreshState, sceneRef]
  );

  const leaveRoom = useCallback(() => {
    sceneRef.current?.disconnectMultiplayer();
    setStatusMessage(null);
    refreshState();
  }, [refreshState, sceneRef]);

  return {
    auth,
    setAuth,
    roomId,
    peers,
    invites,
    friends,
    invitedIds,
    statusMessage,
    createRoom,
    joinRoomByCode,
    joinInvite,
    inviteFriend,
    leaveRoom,
    refreshState,
  };
}