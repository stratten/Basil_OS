const NATIVE_HOST_NAME = 'com.basil.browser_bridge';

let port = null;

function connectNativeHost() {
  if (port) return port;
  port = chrome.runtime.connectNative(NATIVE_HOST_NAME);
  port.onMessage.addListener((message) => {
    void handleHostRequest(message);
  });
  port.onDisconnect.addListener(() => {
    port = null;
  });
  return port;
}

async function handleHostRequest(message) {
  const { id, method, params = {} } = message || {};
  const reply = (result, error) => {
    if (!port) return;
    if (error) {
      port.postMessage({ id, error: { message: String(error) } });
    } else {
      port.postMessage({ id, result });
    }
  };

  try {
    switch (method) {
      case 'browser.listTabs': {
        const tabs = await chrome.tabs.query({});
        reply({
          tabs: tabs.map((tab) => ({
            id: tab.id,
            windowId: tab.windowId,
            active: Boolean(tab.active),
            title: tab.title || '',
            url: tab.url || '',
          })),
        });
        return;
      }
      case 'browser.screenshotVisibleTab': {
        const dataUrl = await chrome.tabs.captureVisibleTab(params.windowId, { format: 'png' });
        reply({ dataUrl });
        return;
      }
      case 'browser.executeScript': {
        const tabId = params.tabId;
        if (typeof tabId !== 'number' || typeof params.expression !== 'string') {
          reply(null, 'tabId (number) and expression (string) are required');
          return;
        }
        const results = await chrome.scripting.executeScript({
          target: { tabId },
          func: (expr) => {
            // Executed only after Basil backend approval and tree-sitter-javascript verification.
            // eslint-disable-next-line no-new-func
            return new Function(`"use strict"; return (${expr});`)();
          },
          args: [params.expression],
        });
        reply({ value: results[0]?.result ?? null });
        return;
      }
      default:
        reply(null, `Unsupported method: ${String(method)}`);
    }
  } catch (err) {
    reply(null, err instanceof Error ? err.message : String(err));
  }
}

chrome.runtime.onInstalled.addListener(() => {
  connectNativeHost();
});

chrome.runtime.onStartup.addListener(() => {
  connectNativeHost();
});
