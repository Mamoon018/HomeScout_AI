export function inputTraceExpressions(inputExpression: string) {
  return {
    install: `(() => {
      window.__homeScoutInputTrace?.dispose();
      const controller = new AbortController(); const ids = new WeakMap(); let nextId = 0; let serial = 0;
      const events = []; const important = []; const counts = { trustedInput: 0, untrustedInput: 0, keydown: 0, trustedClick: 0, untrustedClick: 0, lastInputFieldId: null };
      const field = () => ${inputExpression};
      const id = node => { if (!node) return null; if (!ids.has(node)) ids.set(node, ++nextId); return ids.get(node); };
      const value = node => node ? String('value' in node ? node.value : node.textContent || '').slice(0, 120) : '';
      const emit = (kind, extra = {}) => {
        const event = { id: ++serial, ms: Math.round(performance.now()), kind, ...extra }; events.push(event);
        if (kind === 'field-replaced' || kind === 'window-blur' || (kind === 'text-changed' && extra.previous && !extra.query)) { important.push(event); if (important.length > 20) important.shift(); }
        if (events.length > 160) events.shift();
      };
      let previousId; let previousValue;
      const sample = () => {
        const node = field(); const fieldId = id(node); const query = value(node);
        if (previousId !== undefined && previousId !== fieldId) emit('field-replaced', { previousId, fieldId });
        if (previousValue !== undefined && previousValue !== query) emit('text-changed', { fieldId, previous: previousValue, query });
        previousId = fieldId; previousValue = query;
        return { url: location.origin + location.pathname, timeOrigin: performance.timeOrigin, fieldId, query, connected: !!node?.isConnected, fieldFocused: document.activeElement === node, documentHasFocus: document.hasFocus(), visibility: document.visibilityState, readyState: document.readyState, ...counts };
      };
      for (const type of ['keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'compositionstart', 'compositionend', 'focusin', 'focusout', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click']) {
        document.addEventListener(type, event => {
          const node = field(); const target = event.target;
          const related = node && (node === target || node.contains(target));
          const ai = event.composedPath().some(item => item instanceof Element && item.matches('button,a,[role="button"]') && /\\bai\\b/i.test([item.getAttribute('aria-label'), item.textContent].join(' ')));
          if (!related && !ai) return;
          if (related && type === 'input') { counts[event.isTrusted ? 'trustedInput' : 'untrustedInput']++; if (event.isTrusted) counts.lastInputFieldId = id(node); }
          if (related && type === 'keydown') counts.keydown++;
          if (ai && type === 'click') counts[event.isTrusted ? 'trustedClick' : 'untrustedClick']++;
          emit(type, { fieldId: id(node), targetId: id(target), trusted: event.isTrusted, key: event.key === 'Enter' ? 'Enter' : event.key?.length === 1 ? 'character' : event.key, inputType: event.inputType, defaultPrevented: event.defaultPrevented, documentHasFocus: document.hasFocus() });
          sample();
        }, { capture: true, signal: controller.signal });
      }
      document.addEventListener('visibilitychange', () => emit('visibility', { value: document.visibilityState }), { signal: controller.signal });
      for (const type of ['focus', 'blur']) window.addEventListener(type, () => emit('window-' + type), { signal: controller.signal });
      const observer = new MutationObserver(sample); observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true });
      window.__homeScoutInputTrace = { snapshot: () => ({ ...sample(), events: Array.from(new Map([...important, ...events].map(event => [event.id, event])).values()).sort((a, b) => a.id - b.id) }), dispose: () => { controller.abort(); observer.disconnect(); } };
      sample(); return true;
    })()`,
    snapshot: `window.__homeScoutInputTrace?.snapshot() ?? null`,
    dispose: `(() => { window.__homeScoutInputTrace?.dispose(); delete window.__homeScoutInputTrace; })()`,
  }
}

export type InputSnapshot = { url: string; timeOrigin: number; fieldId: number | null; query: string; fieldFocused: boolean; documentHasFocus: boolean; trustedInput: number; lastInputFieldId: number | null; keydown: number; trustedClick: number; untrustedClick: number; events: Record<string, unknown>[] }
export type InputTracking = { focusEmulationEnabled: boolean; checkpoints: Record<string, unknown>[]; pageEvents: Record<string, unknown>[]; browserEvents: Record<string, unknown>[] }

/** Redacted, bounded browser-side request/navigation/error history. No bodies/headers. */
export function trackProbeBrowserEvents(api: typeof chrome, tabId: number, tracking: InputTracking) {
  const requests = new Set<string>()
  const safeUrl = (raw: unknown) => { try { const url = new URL(String(raw)); return ['http:', 'https:'].includes(url.protocol) ? url.origin + url.pathname : url.protocol } catch { return '' } }
  const add = (event: Record<string, unknown>) => { if (tracking.browserEvents.length >= 100) tracking.browserEvents.shift(); tracking.browserEvents.push({ at: new Date().toISOString(), ...event }) }
  const listener = (source: chrome.debugger.Debuggee, method: string, parameters?: object) => {
    if (source.tabId !== tabId) return
    const data = (parameters ?? {}) as Record<string, unknown>
    if (method === 'Page.frameNavigated') { const frame = data.frame as Record<string, unknown> | undefined; if (frame && !frame.parentId) add({ kind: 'navigation', url: safeUrl(frame.url), loaderId: frame.loaderId }) }
    if (method === 'Runtime.exceptionThrown') { const detail = data.exceptionDetails as Record<string, unknown>; const error = detail?.exception as Record<string, unknown> | undefined; add({ kind: 'page-error', message: String(error?.description ?? detail?.text ?? 'Uncaught exception').slice(0, 300) }) }
    if (method === 'Network.requestWillBeSent' && ['Document', 'XHR', 'Fetch'].includes(String(data.type))) {
      const request = data.request as Record<string, unknown>; const url = safeUrl(request.url)
      let host = ''; try { host = new URL(url).hostname } catch { return }
      if (!(host === 'apartments.com' || host.endsWith('.apartments.com') || host === '127.0.0.1') || requests.size >= 100) return
      requests.add(String(data.requestId)); add({ kind: 'request', requestId: data.requestId, type: data.type, method: request.method, url })
    }
    if (method === 'Network.responseReceived' && requests.has(String(data.requestId))) { const response = data.response as Record<string, unknown>; add({ kind: 'response', requestId: data.requestId, status: response.status, url: safeUrl(response.url) }) }
    if (method === 'Network.loadingFailed' && requests.has(String(data.requestId))) add({ kind: 'request-failed', requestId: data.requestId, error: data.errorText, blockedReason: data.blockedReason })
    if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') requests.delete(String(data.requestId))
  }
  api.debugger.onEvent?.addListener(listener)
  return () => { api.debugger.onEvent?.removeListener(listener); requests.clear() }
}
