// Disconnect DevTools before tearing down the isolated browser. Closing the
// browser through its own live page socket can strand a Node test after the
// last assertion. Only address the target in the process started by the test.
export async function closeTestPage(socket, port, targetId) {
  if (socket.readyState === WebSocket.OPEN) {
    await new Promise(resolve => {
      const timeout = setTimeout(resolve, 1500);
      socket.addEventListener('close', () => {
        clearTimeout(timeout);
        resolve();
      }, { once: true });
      socket.close();
    });
  }
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/close/${encodeURIComponent(targetId)}`, {
      signal: AbortSignal.timeout(1500), redirect: 'error',
    });
    await response.text();
  } catch {
    // The browser may already be gone. The caller still owns process cleanup.
  }
}
