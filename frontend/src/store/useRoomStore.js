import { useState, useCallback, useRef, useEffect } from 'react';
import { Client } from '@stomp/stompjs';

const WS_URL = 'http://localhost:8080/ws';

export function useRoomStore(roomId, userId = 'user', userName = 'user') {
  const [terminalLines, setTerminalLines] = useState([]);
  const [isRunning, setIsRunning] = useState(false);
  const [activeTerminalTab, setActiveTerminalTab] = useState('terminal');
  const [activityItems, setActivityItems] = useState([]);
  const [connectionStatus, setConnectionStatus] = useState('connecting');
  const [currentSubmissionId, setCurrentSubmissionId] = useState(null);
  const [submissionHistory, setSubmissionHistory] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  const stompClientRef = useRef(null);
  const subscriptionsRef = useRef([]);
  const activeExecutionRef = useRef(null);
  const wasDisconnectedRef = useRef(false);

  // Connect to STOMP WebSocket
  useEffect(() => {
    if (!roomId) return;

    setConnectionStatus('connecting');

    const client = new Client({
      brokerURL: WS_URL.replace('http://', 'ws://'),
      connectHeaders: {
        'user-id': userId,
        'user-name': userName,
      },
      reconnectDelay: 2000,
      heartbeatIncoming: 10000,
      heartbeatOutgoing: 10000,
      onConnect: () => {
        console.log('STOMP connected for room:', roomId);

        // Detect reconnect after a disconnect during active execution.
        // If the 'completed'/'failed' event was broadcast while we were
        // disconnected, it's lost — we need to recover via the REST API.
        const hadActiveExecution = activeExecutionRef.current !== null;
        const wasDisconnected = wasDisconnectedRef.current;
        wasDisconnectedRef.current = false;

        if (hadActiveExecution && wasDisconnected) {
          const submissionId = activeExecutionRef.current;
          addActivity('Reconnected — checking submission status...');
          // Fetch the execution result to recover any missed output or event
          fetch(`http://localhost:8080/api/submissions/${submissionId}/result?roomId=${roomId}`)
            .then((r) => r.json())
            .then((data) => {
              if (data.status === 'success' || data.status === 'failed' || data.status === 'dead_letter') {
                // Execution completed while we were disconnected — replay output.
                // We clear first to avoid duplicating any lines that arrived
                // before the disconnect.
                const replayStdout = data.stdout
                  ? data.stdout.split('\n').map((text) => ({ text, stream: 'stdout' }))
                  : [];
                const replayStderr = data.stderr
                  ? data.stderr.split('\n').map((text) => ({ text, stream: 'stderr', color: 'var(--red)' }))
                  : [];
                setTerminalLines([...replayStdout, ...replayStderr]);
                setIsRunning(false);
                activeExecutionRef.current = null;
                setCurrentSubmissionId(null);
                addActivity(
                  data.status === 'success'
                    ? 'Code executed successfully'
                    : 'Code execution failed'
                );
              } else if (data.status === 'processing' || data.status === 'queued') {
                // Still running — streaming will continue via STOMP
                addActivity('Reconnected — execution still in progress');
              }
            })
            .catch(() => {
              // If the fetch fails, we can't recover — mark as unknown
              setIsRunning(false);
              activeExecutionRef.current = null;
              setCurrentSubmissionId(null);
              addActivity('Execution status unknown after reconnect — please re-run');
              setTerminalLines((prev) => [
                ...prev,
                { text: '⚠ WebSocket reconnected but output may be incomplete', color: 'var(--orange)' },
              ]);
            });
        }

        setConnectionStatus('connected');
        addActivity('Connected to room');

        // Subscribe to output lines
        const outputSub = client.subscribe('/topic/room/' + roomId + '/output', (message) => {
          const data = JSON.parse(message.body);
          if (data.type === 'line') {
            setTerminalLines((prev) => [
              ...prev,
              {
                text: data.text,
                stream: data.stream,
                color: data.stream === 'stderr' ? 'var(--red)' : undefined,
              },
            ]);
          }
        });

        // Subscribe to lifecycle events
        const eventsSub = client.subscribe('/topic/room/' + roomId + '/events', (message) => {
          const data = JSON.parse(message.body);
          if (data.type === 'event') {
            if (data.event === 'processing') {
              activeExecutionRef.current = data.submissionId;
              setIsRunning(true);
              setTerminalLines([]);
              setCurrentSubmissionId(data.submissionId);
              addActivity('Code is running...');
            } else if (data.event === 'completed' || data.event === 'failed') {
              activeExecutionRef.current = null;
              setIsRunning(false);
              setCurrentSubmissionId(null);
              addActivity(
                data.event === 'completed'
                  ? 'Code executed successfully'
                  : 'Code execution failed'
              );
            }
          }
        });

        subscriptionsRef.current = [outputSub, eventsSub];
      },
      onDisconnect: () => {
        // Track that we were disconnected in case an execution was active
        wasDisconnectedRef.current = true;
        setConnectionStatus('disconnected');
      },
      onStompError: (error) => {
        console.error('STOMP error:', error);
        wasDisconnectedRef.current = true;
        setConnectionStatus('disconnected');
      },
    });

    stompClientRef.current = client;
    client.activate();

    return () => {
      subscriptionsRef.current.forEach((sub) => sub.unsubscribe());
      subscriptionsRef.current = [];
      if (client.active) {
        client.deactivate();
      }
      stompClientRef.current = null;
      activeExecutionRef.current = null;
      setConnectionStatus('disconnected');
    };
  }, [roomId]);

  const addActivity = useCallback((text) => {
    setActivityItems((prev) => [...prev, { text, timestamp: Date.now() }]);
  }, []);

  const clearTerminal = useCallback(() => {
    setTerminalLines([]);
    setCurrentSubmissionId(null);
  }, []);

  const cancelRun = useCallback(() => {
    setIsRunning(false);
    setCurrentSubmissionId(null);
  }, []);

  const runCode = useCallback(
    async (code, language) => {
      if (connectionStatus !== 'connected') {
        setTerminalLines((prev) => [
          ...prev,
          { text: 'WebSocket not connected. Please wait...', color: 'var(--orange)' },
        ]);
        return;
      }

      cancelRun();
      setTerminalLines([]);

      try {
        const response = await fetch('http://localhost:8080/api/submit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            language: language,
            code: code,
            roomId: roomId,
            userId: userId,
          }),
        });
        const data = await response.json();
        setCurrentSubmissionId(data.submissionId);
      } catch (err) {
        setTerminalLines((prev) => [
          ...prev,
          { text: 'Error: ' + err.message, color: 'var(--red)' },
        ]);
        setIsRunning(false);
      }
    },
    [cancelRun, roomId, connectionStatus]
  );

  // Fetch submission history for this room
  const fetchHistory = useCallback(async () => {
    if (!roomId) return;
    setHistoryLoading(true);
    try {
      const response = await fetch(`http://localhost:8080/api/room/${roomId}/submissions`);
      if (response.ok) {
        const data = await response.json();
        setSubmissionHistory(data);
      }
    } catch (err) {
      console.error('Failed to fetch submission history:', err);
    } finally {
      setHistoryLoading(false);
    }
  }, [roomId]);

  // Fetch history on mount and after each run completes
  useEffect(() => {
    fetchHistory();
  }, [fetchHistory]);

  // Re-fetch history when a run completes
  useEffect(() => {
    if (!isRunning && currentSubmissionId === null && activityItems.length > 0) {
      const lastActivity = activityItems[activityItems.length - 1];
      if (lastActivity.text.includes('successfully') || lastActivity.text.includes('failed')) {
        setTimeout(fetchHistory, 500);
      }
    }
  }, [isRunning, currentSubmissionId, activityItems]);

  return {
    terminalLines,
    isRunning,
    currentSubmissionId,
    activeTerminalTab,
    setActiveTerminalTab,
    activityItems,
    connectionStatus,
    submissionHistory,
    historyLoading,
    fetchHistory,
    clearTerminal,
    runCode,
    cancelRun,
    addActivity,
  };
}
