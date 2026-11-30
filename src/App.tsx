import React, { useState, useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import Login from './components/Login';
import Player from './components/Player';
import Admin from './components/Admin';
import { AuthSession, Server, UserInfo } from './types';

const AUTH_STORAGE_KEY = 'xtream_auth_v2';

function loadSavedAuth(): AuthSession | null {
  try {
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      parsed.server &&
      typeof parsed.server.id === 'number' &&
      typeof parsed.server.name === 'string' &&
      typeof parsed.user === 'string' &&
      typeof parsed.pass === 'string' &&
      typeof parsed.sessionId === 'string'
    ) {
      return parsed as AuthSession;
    }
  } catch {
    localStorage.removeItem(AUTH_STORAGE_KEY);
  }
  return null;
}

function generateSessionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `sess_${crypto.randomUUID()}`;
  }
  return `sess_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
}

export default function App() {
  const [auth, setAuth] = useState<AuthSession | null>(() => loadSavedAuth());

  // Heartbeat every 90 seconds to keep session alive and auto-recover after container restarts
  useEffect(() => {
    if (!auth) return;

    const sendHeartbeat = async () => {
      try {
        await fetch('/api/session/heartbeat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId: auth.sessionId,
            user: auth.user,
            serverName: auth.server.name,
            serverId: auth.server.id,
          }),
        });
      } catch (err) {
        console.error('Heartbeat error:', err);
      }
    };

    sendHeartbeat();
    const interval = setInterval(sendHeartbeat, 90_000);
    return () => clearInterval(interval);
  }, [auth]);

  const handleLogin = async (
    server: Server,
    user: string,
    pass: string,
    userInfo?: UserInfo
  ) => {
    const sessionId = generateSessionId();
    const authData: AuthSession = { server, user, pass, sessionId, userInfo };

    try {
      await fetch('/api/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId,
          user,
          serverName: server.name,
          serverId: server.id,
        }),
      });
    } catch (err) {
      console.error('Error creating session:', err);
    }

    setAuth(authData);
    try {
      localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(authData));
    } catch {
      // Ignore storage quota errors
    }
  };

  const handleLogout = async () => {
    if (auth?.sessionId) {
      try {
        await fetch(`/api/session/${encodeURIComponent(auth.sessionId)}`, {
          method: 'DELETE',
        });
      } catch (err) {
        console.error('Error ending session:', err);
      }
    }
    setAuth(null);
    localStorage.removeItem(AUTH_STORAGE_KEY);
    localStorage.removeItem('xtream_auth');
  };

  return (
    <BrowserRouter>
      <Routes>
        <Route
          path="/"
          element={
            auth ? (
              <Player
                server={auth.server}
                user={auth.user}
                pass={auth.pass}
                userInfo={auth.userInfo}
                onLogout={handleLogout}
              />
            ) : (
              <Login onLogin={handleLogin} />
            )
          }
        />
        <Route path="/admin" element={<Admin />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
