import { useRef, useEffect, useState, useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Editor from '@monaco-editor/react';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { MonacoBinding } from 'y-monaco';
import { getUserId } from '../utils/identity';
import Terminal from '../components/Terminal';
import Sidebar from '../components/Sidebar';
import SettingsModal, { loadEditorSettings, saveEditorSettings } from '../components/SettingsModal';
import Toast, { useToast } from '../components/Toast';
import { useRoomStore } from '../store/useRoomStore';
import './RoomPage.css';

const COLLAB_WS = 'ws://localhost:8080/collab';

const USER_COLORS = [
  { color: '#dc2626', light: '#fecaca' },
  { color: '#ea580c', light: '#fed7aa' },
  { color: '#ca8a04', light: '#fef08a' },
  { color: '#16a34a', light: '#bbf7d0' },
  { color: '#2563eb', light: '#bfdbfe' },
  { color: '#7c3aed', light: '#ddd6fe' },
  { color: '#db2777', light: '#fbcfe8' },
  { color: '#0891b2', light: '#a5f3fc' },
];

function getUserColor(name) {
  // Deterministic color selection based on name hash
  let hash = 5381;
  for (let i = 0; i < name.length; i++) {
    hash = ((hash << 5) + hash) + name.charCodeAt(i);
  }
  return USER_COLORS[Math.abs(hash) % USER_COLORS.length];
}

function SettingsIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className="room__icon-svg"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z" />
      <path d="M18.37 7.29l.74-1.28a1 1 0 0 0-.37-1.36l-1.23-.71a1 1 0 0 0-1.36.37l-.74 1.28" />
      <path d="M15 4.5V3a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v1.5" />
      <path d="M5.63 7.29l-.74-1.28a1 1 0 0 1 .37-1.36l1.23-.71a1 1 0 0 1 1.36.37l.74 1.28" />
      <path d="M9 19.5V21a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1v-1.5" />
      <path d="M18.37 16.71l.74 1.28a1 1 0 0 1-.37 1.36l-1.23.71a1 1 0 0 1-1.36-.37l-.74-1.28" />
      <path d="M5.63 16.71l-.74 1.28a1 1 0 0 0 .37 1.36l1.23.71a1 1 0 0 0 1.36-.37l.74-1.28" />
    </svg>
  );
}

function LeaveIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className="room__icon-svg"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M13 12h-8" />
      <path d="M9 15l-3-3 3-3" />
      <path d="M5 12V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7" />
      <path d="M17 12h-2" opacity="0.5" />
    </svg>
  );
}

const LANG_TO_MONACO = {
  Python: 'python',
  Java: 'java',
  'C++': 'cpp',
  JavaScript: 'javascript',
  TypeScript: 'typescript',
  Go: 'go',
  Rust: 'rust',
};

const MONACO_TO_LANG = Object.fromEntries(
  Object.entries(LANG_TO_MONACO).map(([k, v]) => [v, k])
);

const STARTER_CODE = {
  python: `# Pair here with your teammate

def fibonacci(n):
    if n <= 1:
        return n
    return fibonacci(n - 1) + fibonacci(n - 2)

print(fibonacci(10))
`,
  java: `// Pair here with your teammate

public class Main {
    public static int fibonacci(int n) {
        if (n <= 1) return n;
        return fibonacci(n - 1) + fibonacci(n - 2);
    }

    public static void main(String[] args) {
        System.out.println(fibonacci(10));
    }
}
`,
  cpp: `// Pair here with your teammate
#include <iostream>

int fibonacci(int n) {
    if (n <= 1) return n;
    return fibonacci(n - 1) + fibonacci(n - 2);
}

int main() {
    std::cout << fibonacci(10) << std::endl;
    return 0;
}
`,
};

export default function RoomPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const roomId = searchParams.get('roomId') || 'CC-UNKNOWN';
  const name = searchParams.get('name') || 'user';
  const lang = searchParams.get('lang') || 'Python';
  // Use the persistent userId from localStorage.
  // Falls back to generating a new crypto.randomUUID() if never created.
  const userId = searchParams.get('userId') || getUserId();
  const monacoLang = LANG_TO_MONACO[lang] || 'python';
  const [roomLanguage, setRoomLanguage] = useState(monacoLang);
  const roomLangRef = useRef(roomLanguage);
  // Keep ref in sync so Yjs observers always read the latest value
  useEffect(() => { roomLangRef.current = roomLanguage; }, [roomLanguage]);

  const toast = useToast();
  const store = useRoomStore(roomId, userId, name);
  const editorRef = useRef(null);
  const collabRef = useRef(null);
  const settingsButtonRef = useRef(null);
  const [showSettings, setShowSettings] = useState(false);
  const [editorSettings, setEditorSettings] = useState(() => loadEditorSettings());
  const [collaborators, setCollaborators] = useState([]);
  const [collabStatus, setCollabStatus] = useState('connecting');
  const settingsSnapshotRef = useRef(editorSettings);

  useEffect(() => {
    setEditorSettings(loadEditorSettings());
  }, []);

  useEffect(() => {
    if (!editorRef.current) return;
    editorRef.current.updateOptions({
      fontSize: editorSettings.fontSize,
      tabSize: editorSettings.tabSize,
    });
  }, [editorSettings.fontSize, editorSettings.tabSize]);

  // Cleanup Yjs resources on unmount
  useEffect(() => {
    return () => {
      if (collabRef.current) {
        clearTimeout(collabRef.current.initTimer);
        try {
          collabRef.current.binding.destroy();
        } catch (_) {}
        try {
          collabRef.current.provider.destroy();
        } catch (_) {}
        try {
          collabRef.current.ydoc.destroy();
        } catch (_) {}
        collabRef.current = null;
      }
    };
  }, []);

  const handleEditorMount = useCallback((editor, monaco) => {
    editorRef.current = editor;
    editor.updateOptions({
      fontSize: editorSettings.fontSize,
      tabSize: editorSettings.tabSize,
    });

    // Force LF line endings on all clients so character offsets stay
    // consistent across platforms. Without this, Windows (CRLF) and
    // Mac/Linux (LF) calculate different absolute positions for the
    // same line, causing the y-monaco binding to apply edits at the
    // wrong offset — the classic "line drift" bug in collaborative
    // editing. This must be set BEFORE the binding connects.
    const model = editor.getModel();
    if (model && model.getEOL() !== monaco.editor.EndOfLineSequence.LF) {
      model.setEOL(monaco.editor.EndOfLineSequence.LF);
    }

    const userColor = getUserColor(name);

    // Create Yjs document
    const ydoc = new Y.Doc();
    const yText = ydoc.getText('monaco');
    // Shared room metadata (language, etc.) — synced to all users via Yjs
    const roomMeta = ydoc.getMap('room-meta');

    // Create WebSocket provider for real-time sync
    const provider = new WebsocketProvider(COLLAB_WS, roomId, ydoc, {
      connect: true,
      maxBackoffTime: 2500,
    });

    // Track Yjs connection status independently from STOMP
    setCollabStatus('connecting');
    provider.on('status', (event) => {
      setCollabStatus(event.status);
    });

    // Reduce awareness timeout: stale remote states cleaned up after 5s
    // instead of the default 30s, so disconnected user cursors disappear promptly.
    provider.awareness._timeout = 5000;

    // Set user awareness (name + cursor color)
    provider.awareness.setLocalStateField('user', {
      name: name,
      userId: userId,
      color: userColor.color,
      colorLight: userColor.light,
    });

    // Track connected collaborators via awareness, deduplicated by userId
    provider.awareness.on('change', () => {
      const seen = new Map();
      const states = Array.from(provider.awareness.getStates().entries())
        .filter(([, s]) => s.user && s.user.name)
        // Sort: most recent clientId first, so we keep the newest entry per userId
        .sort(([aId], [bId]) => bId - aId)
        .filter(([clientId, s]) => {
          const key = s.user.userId || s.user.name;
          if (seen.has(key)) return false;
          seen.set(key, clientId);
          return true;
        })
        .map(([, s]) => ({
          name: s.user.name,
          color: s.user.color || userColor.color,
        }));
      setCollaborators(states);
    });

    // Bind Monaco Editor ↔ Yjs document
    const binding = new MonacoBinding(
      yText,
      editor.getModel(),
      new Set([editor]),
      provider.awareness,
    );

    // Sync the room language + starter code on Yjs sync.
    // This eliminates the race condition where two simultaneous joiners
    // both insert starter code or set different languages.
    let initTimer;
    const onSync = (isSynced) => {
      if (isSynced) {
        const existingLang = roomMeta.get('language');

        if (existingLang) {
          // Room already has a language — switch to it
          if (existingLang !== roomLangRef.current) {
            setRoomLanguage(existingLang);
            monaco.editor.setModelLanguage(editor.getModel(), existingLang);
          }
        } else if (yText.toString() === '') {
          // First user in room — set the shared language and insert starter code
          roomMeta.set('language', monacoLang);
          const starterCode = STARTER_CODE[monacoLang] || STARTER_CODE.python;
          yText.insert(0, starterCode);
        }

        // Clean up the one-shot sync listener
        provider.off('sync', onSync);
        clearTimeout(initTimer);
      }
    };
    provider.on('sync', onSync);

    // Fallback timeout: if Yjs never syncs (e.g. server unreachable),
    // initialize the room with the URL param's language and starter code.
    initTimer = setTimeout(() => {
      provider.off('sync', onSync);
      if (!roomMeta.get('language')) {
        roomMeta.set('language', monacoLang);
      }
      if (yText.toString() === '') {
        const starterCode = STARTER_CODE[monacoLang] || STARTER_CODE.python;
        yText.insert(0, starterCode);
      }
    }, 8000);

    // Observe room-meta for language changes made by other users
    roomMeta.observe((event) => {
      if (event.keysChanged.has('language')) {
        const newLang = roomMeta.get('language');
        if (newLang && newLang !== roomLangRef.current) {
          setRoomLanguage(newLang);
          const model = editor.getModel();
          if (model) {
            monaco.editor.setModelLanguage(model, newLang);
          }
        }
      }
    });

    collabRef.current = { ydoc, provider, binding, initTimer };
  }, [roomId, name, userId, monacoLang, editorSettings.fontSize, editorSettings.tabSize]);

  const roomLangDisplay = MONACO_TO_LANG[roomLanguage] || roomLanguage;

  function handleCopyRoomId() {
    navigator.clipboard.writeText(roomId).catch(() => {});
    toast.trigger('Room ID copied');
  }

  function handleLeave() {
    store.cancelRun();
    navigate('/');
  }

  function handleRun() {
    const code = editorRef.current?.getValue();
    if (code) {
      store.runCode(code, roomLanguage);
    }
  }

  // Ctrl/Cmd+Enter to run
  useEffect(() => {
    function onKeyDown(e) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        handleRun();
      }
    }
    window.addEventListener('keydown', onKeyDown); {}
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  function openSettings() {
    settingsSnapshotRef.current = editorSettings;
    setShowSettings(true);
  }

  function handlePreviewSettings(nextSettings) {
    setEditorSettings(nextSettings);
  }

  function handleCancelSettings() {
    setEditorSettings(settingsSnapshotRef.current);
    setShowSettings(false);
  }

  function handleSaveSettings(nextSettings) {
    setEditorSettings(nextSettings);
    saveEditorSettings(nextSettings);
    setShowSettings(false);
  }

  return (
    <div className="room">
      <Toast show={toast.show} message={toast.message} />
      <SettingsModal
        isOpen={showSettings}
        onClose={() => setShowSettings(false)}
        onCancel={handleCancelSettings}
        onSave={handleSaveSettings}
        onPreviewChange={handlePreviewSettings}
        initialSettings={settingsSnapshotRef.current}
        triggerRef={settingsButtonRef}
      />

      <header className="room__topbar">
        <div className="room__id-area">
          <span className="room__id-label">Room</span>
          <button className="room__id-pill mono" onClick={handleCopyRoomId}>
            {roomId}
            <i className="ti ti-copy" aria-hidden="true" />
          </button>
        </div>

        <div className="room__actions">
          {/* Collaborator presence */}
          <div className="room__collab-avatars">
            {collaborators.map((c, i) => (
              <div
                key={c.name + i}
                className="room__collab-avatar"
                style={{ backgroundColor: c.color, borderColor: c.color }}
                title={c.name}
              >
                {c.name.charAt(0).toUpperCase()}
              </div>
            ))}
          </div>

          {/* Yjs collaboration connection status */}
          <div
            className={`room__conn-status room__conn-status--${collabStatus}`}
            title={`Editing (Yjs): ${collabStatus}`}
          >
            <div className="room__conn-dot" />
            <span className="room__conn-label">Edit</span>
          </div>

          {/* STOMP output streaming connection status */}
          <div
            className={`room__conn-status room__conn-status--${store.connectionStatus}`}
            title={`Output (STOMP): ${store.connectionStatus}`}
          >
            <div className="room__conn-dot" />
            <span className="room__conn-label">Out</span>
          </div>

          <button
            ref={settingsButtonRef}
            className="room__icon-btn"
            title="Settings"
            aria-label="Settings"
            onClick={openSettings}
          >
            <SettingsIcon />
          </button>

          <button
            className="room__icon-btn room__icon-btn--leave"
            onClick={handleLeave}
            title="Leave room"
            aria-label="Leave room"
          >
            <LeaveIcon />
          </button>
        </div>
      </header>

      <div className="room__body">
        <div className="room__editor-area">
          <div className="room__editor-toolbar">
            <span className="room__lang-badge mono">{roomLangDisplay}</span>
            <button
              className={`room__run-btn${store.isRunning ? ' room__run-btn--running' : ''}`}
              onClick={handleRun}
              disabled={store.isRunning}
            >
              {store.isRunning ? (
                <>
                  <i className="ti ti-loader room__spin" aria-hidden="true" />
                  Running...
                </>
              ) : (
                <>
                  <i className="ti ti-player-play" aria-hidden="true" />
                  Run
                </>
              )}
            </button>
          </div>

          <div className="room__editor-pane">
            <Editor
              height="100%"
              language={roomLanguage}
              // No defaultValue — content is managed by Yjs
              onMount={handleEditorMount}
              loading={<div className="room__editor-skeleton" />}
              options={{
                theme: editorSettings.theme,
                fontSize: editorSettings.fontSize,
                fontFamily: "'JetBrains Mono', monospace",
                lineHeight: 22,
                minimap: { enabled: false },
                scrollBeyondLastLine: false,
                automaticLayout: true,
                tabSize: editorSettings.tabSize,
                padding: { top: 16, bottom: 16 },
                renderLineHighlight: 'none',
                overviewRulerLanes: 0,
                hideCursorInOverviewRuler: true,
                scrollbar: {
                  vertical: 'auto',
                  horizontal: 'auto',
                  verticalScrollbarSize: 6,
                  horizontalScrollbarSize: 6,
                },
              }}
            />
          </div>

          <Terminal
            lines={store.terminalLines}
            activeTab={store.activeTerminalTab}
            onTabChange={store.setActiveTerminalTab}
            onClear={store.clearTerminal}
            activityItems={store.activityItems}
            submissionHistory={store.submissionHistory}
            historyLoading={store.historyLoading}
          />
        </div>

        <Sidebar name={name} activityItems={store.activityItems} />
      </div>
    </div>
  );
}
