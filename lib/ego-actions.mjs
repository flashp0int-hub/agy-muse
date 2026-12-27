import {
  STATUSES,
  evaluatePollSnapshot,
  evaluatePreSendCheck,
  extractUrls,
  hasPendingApprovals,
  hashText,
  isIdleStatusText,
} from './protocol.mjs';

/**
 * Centralized muse.ai DOM selectors grounded in live read-only DOM probe (muse-dom-report.json).
 */
export const SELECTORS = Object.freeze({
  auth: Object.freeze({
    fullPageShell: '[data-hatch-full-page-shell="true"]',
    hydrated: '[data-hatch-shell-hydration-state="hydrated"]',
    contentReady: '[data-hatch-shell-content-state="ready"]',
    navChat: 'a[data-testid="hatch-nav-chat"]',
    statusPill: '[data-hatch-avatar-accessory="status-pill"]',
    loginPasswordInput: 'input[type="password"]',
    loginEmailInput: 'input[type="email"]',
    loggedOutUrlPattern: /\/(login|signin|auth)\b|auth\.meta\.com|facebook\.com\/login/i,
  }),
  status: Object.freeze({
    panelSurface: '[data-hatch-status-panel-surface="true"]',
    agentNameInPanel: '[data-hatch-status-panel-surface="true"] [data-hatch-speech-bubble-name-visible]',
    statusAnnouncer: '[data-hatch-connection-status-announcer="true"]',
    statusPill: '[data-hatch-avatar-accessory="status-pill"]',
    loadingState: '[data-hatch-loading-state="status_panel"]',
    activityTab:
      '[data-hatch-status-panel-surface="true"] button[aria-label="动态"], [data-hatch-status-panel-surface="true"] button[aria-label="Activity"]',
    approvalsTab:
      '[data-hatch-status-panel-surface="true"] button[aria-label="批准"], [data-hatch-status-panel-surface="true"] button[aria-label="Approvals"]',
    identityTab:
      '[data-hatch-status-panel-surface="true"] button[aria-label="身份"], [data-hatch-status-panel-surface="true"] button[aria-label="Identity"]',
    panelScroller: '[data-hatch-status-panel-surface="true"] .group\\/scroller',
    approvalsHistorySection:
      '[data-hatch-status-panel-surface="true"] section[aria-label="批准记录"], [data-hatch-status-panel-surface="true"] section[aria-label="Approval history"], [data-hatch-status-panel-surface="true"] section[data-pel-impression="status_actioned_approvals_impression"]',
    browserBannerHost: '[data-testid="hatch-browser-task-banner-host"]',
  }),
  chat: Object.freeze({
    scrollContainer: '#hatch-chat-scroll',
    logContainer: '[role="log"][aria-label="聊天消息"], [role="log"][aria-label="Chat messages"]',
    logContainerFallback: '[role="log"][data-hatch-chat-column="true"], [role="log"]',
    messageItem: '[role="log"] [data-message-item="true"]',
    assistantMessage: '[role="log"] [data-message-item="true"][data-message-role="assistant"]',
    userMessage: '[role="log"] [data-message-item="true"][data-message-role="user"]',
    assistantBody: '[data-hatch-assistant-message-body="true"]',
    assistantSurrogate: '[data-message-accessibility-surrogate="true"]',
    streamingActive: '[role="log"] [data-hatch-markdown-streaming="true"]',
    routeKey: '[data-hatch-route-key]',
    entryPoint: '[data-hatch-link-entry-point*="\\"entry_point\\":\\"chat\\""]',
    backToMainButton:
      'button[aria-label="返回主要聊天"], button[aria-label="Back to main chat"]',
  }),
  sidechat: Object.freeze({
    newThreadUrl: 'https://muse.ai/thread/new',
    switcherTrigger: '[data-testid="hatch-chat-switcher-trigger"]',
    sidebarShell: '[data-testid="hatch-side-chats-panel-shell"]',
    sidebarNav: 'nav[aria-label="旁聊"], nav[aria-label="Side chats"]',
    sidebarContent: '[data-testid="hatch-side-chats-panel-content"]',
    sidebarSearchInput:
      'nav[aria-label="旁聊"] input[type="search"], nav[aria-label="Side chats"] input[type="search"]',
    emptyState:
      'nav[aria-label="旁聊"] [data-slot="null-state"], nav[aria-label="Side chats"] [data-slot="null-state"]',
    newSidechatButton: 'loc=role:button[name="新旁聊"]',
    newSidechatButtonAlt: 'loc=role:button[name="New side chat"]',
    threadLinks:
      'nav[aria-label="旁聊"] a[href*="/thread/"], nav[aria-label="Side chats"] a[href*="/thread/"]',
  }),
  composer: Object.freeze({
    root: '[data-hatch-composer-root="true"]',
    chrome: '[data-hatch-composer-chrome="true"]',
    textarea: 'textarea[placeholder="消息"], textarea[placeholder="Message"]',
    textareaFallback:
      '[data-hatch-composer-root="true"] textarea, textarea[aria-label="消息"], textarea[aria-label="Message"]',
    fileInput: '[data-hatch-composer-root="true"] input[type="file"], input[type="file"]',
    attachButton:
      'button[data-pel-click="chat_tap_attachment"], button[aria-label="附加文件"], button[aria-label="Attach files"]',
    removeAttachmentButton:
      '[data-hatch-composer-root="true"] button[data-pel-click="chat_remove_attachment_click"]',
    removeAttachmentButtonAlt:
      '[data-hatch-composer-root="true"] button[aria-label="移除附件"], [data-hatch-composer-root="true"] button[aria-label="Remove attachment"]',
    actionSlot: '[data-hatch-composer-action-slot]',
    sendButton:
      '[data-hatch-composer-action="send"] button[aria-label="发送"], [data-hatch-composer-action="send"] button[aria-label="Send"]',
    sendButtonAlt: 'button[data-pel-click="chat_send_message"]',
    stopCandidates: Object.freeze([
      '[data-hatch-composer-action="stop"] button',
      '[data-testid="hatch-browser-task-banner-host"] button',
      '[data-hatch-composer-chrome="true"] button[aria-label*="停止"]',
      '[data-hatch-composer-chrome="true"] button[aria-label*="Stop"]',
      '[data-hatch-composer-chrome="true"] button[data-pel-click*="stop"]',
    ]),
  }),
});

const MUSE_SPACE_PREFIX = 'muse:';
const WARMUP_RE = /(正在预热|连接中|warming\s*up|connecting)/i;

function getEgoApi(overrideApi) {
  const api = {
    taskSpace: overrideApi?.taskSpace ?? globalThis.taskSpace,
    listTaskSpaces: overrideApi?.listTaskSpaces ?? globalThis.listTaskSpaces,
    claimTaskSpace: overrideApi?.claimTaskSpace ?? globalThis.claimTaskSpace,
    takeOverTaskSpace: overrideApi?.takeOverTaskSpace ?? globalThis.takeOverTaskSpace,
  };
  if (typeof api.taskSpace !== 'function' || typeof api.listTaskSpaces !== 'function') {
    throw new Error('ego-browser runtime globals (taskSpace, listTaskSpaces) are not available');
  }
  return api;
}

function makeSpaceName(tag) {
  const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  return `${MUSE_SPACE_PREFIX}${tag}-${suffix}`;
}

function isWarmupStatus(statusText) {
  return typeof statusText === 'string' && WARMUP_RE.test(statusText.trim());
}

function isStatusIdle(statusText) {
  if (typeof statusText !== 'string' || !statusText.trim()) return true;
  return isIdleStatusText(statusText);
}

function extractThreadIdFromUrl(url) {
  if (typeof url !== 'string') return null;
  const m = url.match(/\/thread\/([^/?#]+)/i);
  if (!m || !m[1] || m[1].toLowerCase() === 'new') return null;
  return m[1];
}

function isPersistedThreadUrl(url) {
  return Boolean(extractThreadIdFromUrl(url));
}

function toForwardSlash(filePath) {
  return String(filePath).replaceAll('\\', '/');
}

async function captureScreenshot(page, screenshotsDir, tag = 'capture') {
  if (!screenshotsDir) return null;
  try {
    const fsPromises = await import('node:fs/promises');
    const pathMod = await import('node:path');
    await fsPromises.mkdir(screenshotsDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filePath = pathMod.join(screenshotsDir, `muse-${tag}-${stamp}.png`);
    const saved = await page.screenshot({ path: toForwardSlash(filePath) });
    return typeof saved === 'string' ? saved : filePath;
  } catch {
    return null;
  }
}

async function acquireTaskSpace(api, { spaceId = null, nameTag = 'task', preferTakeOver = false } = {}) {
  let entry;
  if (spaceId !== null && spaceId !== undefined) {
    const spaces = await api.listTaskSpaces();
    entry = spaces.find((s) => s.id === spaceId);
  }

  if (!entry) {
    const task = await api.taskSpace(makeSpaceName(nameTag));
    return { task, created: true, reattached: false };
  }

  let task;
  if (entry.ownership === 'user') {
    task = await api.claimTaskSpace(entry.id);
  } else if (entry.ownership === 'agentDelegatedToUser') {
    task = await api.takeOverTaskSpace(entry.id);
  } else {
    task = await api.taskSpace(entry.id);
  }
  return { task, created: false, reattached: true };
}

async function getOrAdoptPage(task, { preferUserPage = false } = {}) {
  if (preferUserPage && typeof task.userPage === 'function') {
    try {
      const userPage = task.userPage();
      if (userPage) {
        const tabs = await task.tabs();
        const match = tabs.find((t) => t.active) ?? tabs[0];
        if (match && !match.label) {
          return await task.adopt(match.page);
        }
        if (match?.label) {
          return task.page(match.label);
        }
        return userPage;
      }
    } catch {
      // Fall through to tabs/pages inspection.
    }
  }

  const tabs = await task.tabs();
  const activeTab = tabs.find((t) => t.active) ?? tabs[0];
  if (activeTab) {
    if (activeTab.label) {
      return task.page(activeTab.label);
    }
    return await task.adopt(activeTab.page);
  }

  const managed = await task.pages();
  if (managed.length > 0) {
    return managed[0];
  }
  return await task.newPage();
}

async function safeFinishTask(task) {
  if (!task) return;
  try {
    await task.finish({ keep: [] });
  } catch {
    // Best-effort cleanup.
  }
}

async function waitForPageReady(page, { maxWaitMs = 15_000, waitWarmupMs = 12_000 } = {}) {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    const probe = await page.evaluate(
      ({ authSel, composerSel }) => {
        const url = location.href;
        const loggedOutUrl = /\/(login|signin|auth)\b|auth\.meta\.com|facebook\.com\/login/i.test(url);
        const hasShell = Boolean(document.querySelector(authSel.fullPageShell));
        const hasTextarea = Boolean(
          document.querySelector(composerSel.textarea) ||
            document.querySelector(composerSel.textareaFallback),
        );
        const hasLoginInput = Boolean(
          document.querySelector(authSel.loginPasswordInput) ||
            document.querySelector(authSel.loginEmailInput),
        );
        const hydrated = Boolean(document.querySelector(authSel.hydrated));
        return { url, loggedOutUrl, hasShell, hasTextarea, hasLoginInput, hydrated };
      },
      { authSel: SELECTORS.auth, composerSel: SELECTORS.composer },
    );

    if (probe.loggedOutUrl || (probe.hasLoginInput && !probe.hasShell && !probe.hasTextarea)) {
      return { isLoggedIn: false };
    }
    if (probe.hasShell && probe.hasTextarea) {
      if (probe.hydrated || Date.now() - start > 5000) {
        break;
      }
    }
    await page.waitForTimeout(500);
  }

  // Ensure right-hand status panel is visible so status & approvals can be read reliably.
  await ensureStatusPanelOpen(page);

  // Wait out transient cold-load warmup ('正在预热' / '连接中') before treating as busy.
  if (waitWarmupMs > 0) {
    const warmupStart = Date.now();
    while (Date.now() - warmupStart < waitWarmupMs) {
      const status = await readQuickStatus(page);
      if (!status.isLoggedIn) {
        return { isLoggedIn: false };
      }
      if (!isWarmupStatus(status.statusText)) {
        break;
      }
      await page.waitForTimeout(1000);
    }
  }

  return { isLoggedIn: true };
}

async function ensureStatusPanelOpen(page) {
  const state = await page.evaluate(
    ({ statusSel }) => ({
      hasPanel: Boolean(document.querySelector(statusSel.panelSurface)),
      hasPill: Boolean(document.querySelector(statusSel.statusPill)),
    }),
    { statusSel: SELECTORS.status },
  );
  if (!state.hasPanel && state.hasPill) {
    try {
      await page.click(SELECTORS.status.statusPill, { label: 'open muse status panel' });
      await page.waitForTimeout(600);
    } catch {
      // Non-fatal if pill is unclickable.
    }
  }
}

async function readQuickStatus(page) {
  return await page.evaluate(
    ({ authSel, statusSel, composerSel }) => {
      const url = location.href;
      const loggedOutUrl = /\/(login|signin|auth)\b|auth\.meta\.com|facebook\.com\/login/i.test(url);
      const hasShell = Boolean(document.querySelector(authSel.fullPageShell));
      const hasTextarea = Boolean(
        document.querySelector(composerSel.textarea) ||
          document.querySelector(composerSel.textareaFallback),
      );
      const hasLoginInput = Boolean(
        document.querySelector(authSel.loginPasswordInput) ||
          document.querySelector(authSel.loginEmailInput),
      );
      const isLoggedIn = !loggedOutUrl && hasShell && hasTextarea && !hasLoginInput;
      if (!isLoggedIn) {
        return { isLoggedIn: false, agentName: null, statusText: '' };
      }

      let agentName = null;
      let statusText = '';

      const nameEl = document.querySelector(statusSel.agentNameInPanel);
      if (nameEl) {
        agentName = (nameEl.textContent || '').trim() || null;
        const parent = nameEl.parentElement;
        if (parent) {
          const siblingTitled = [...parent.querySelectorAll('span[title]')].find(
            (el) => !nameEl.contains(el) && el.textContent?.trim() && el.textContent.trim() !== agentName,
          );
          if (siblingTitled) {
            statusText = (siblingTitled.getAttribute('title') || siblingTitled.textContent || '').trim();
          } else {
            const lines = (parent.innerText || '')
              .split(/\r?\n/)
              .map((l) => l.trim())
              .filter(Boolean);
            if (lines.length >= 2) {
              statusText = lines[1];
            }
          }
        }
      }

      const pill = document.querySelector(statusSel.statusPill);
      if (!agentName && pill) {
        agentName =
          pill.getAttribute('aria-label')?.trim() ||
          pill.querySelector('span[title]')?.textContent?.trim() ||
          (pill.innerText || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)[0] ||
          null;
      }

      if (!statusText) {
        const announcer = document.querySelector(statusSel.statusAnnouncer);
        const rawAnnouncer = (announcer?.textContent || '').trim();
        if (rawAnnouncer) {
          statusText =
            agentName && rawAnnouncer.startsWith(agentName)
              ? rawAnnouncer.slice(agentName.length).trim()
              : rawAnnouncer;
        }
      }

      if (!statusText && pill) {
        const pillLines = (pill.innerText || '')
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        if (pillLines.length >= 2) {
          statusText = pillLines[1];
        }
      }

      return { isLoggedIn: true, agentName, statusText };
    },
    { authSel: SELECTORS.auth, statusSel: SELECTORS.status, composerSel: SELECTORS.composer },
  );
}

/**
 * Inspect pending approvals in the right-hand '批准' tab (STRICTLY READ-ONLY).
 * Never clicks any approve/allow/deny/reject button; ignores historical '批准记录'.
 */
async function scanApprovalsReadOnly(page) {
  await ensureStatusPanelOpen(page);

  const tabState = await page.evaluate(
    ({ statusSel }) => {
      const btn = document.querySelector(statusSel.approvalsTab);
      if (!btn) return { exists: false, pressed: false };
      return {
        exists: true,
        pressed: btn.getAttribute('aria-pressed') === 'true',
      };
    },
    { statusSel: SELECTORS.status },
  );

  if (tabState.exists && !tabState.pressed) {
    try {
      await page.click(SELECTORS.status.approvalsTab, { label: 'inspect muse approvals tab' });
      await page.waitForTimeout(700);
    } catch {
      // Fall through to passive scan & settle check.
    }
  } else if (tabState.exists) {
    // Allow async WebSocket approval cards to hydrate even when tab is already active.
    await page.waitForTimeout(300);
  }

  // Wait briefly if status panel is still loading (both freshly clicked and already-pressed states)
  const loadStart = Date.now();
  while (Date.now() - loadStart < 3500) {
    const loading = await page.evaluate(
      (sel) => Boolean(document.querySelector(sel)),
      SELECTORS.status.loadingState,
    );
    if (!loading) break;
    await page.waitForTimeout(250);
  }

  return await page.evaluate(
    ({ statusSel, chatSel }) => {
      const pending = [];
      const seen = new Set();

      const addItem = (text) => {
        const clean = String(text || '').replace(/\s+/g, ' ').trim();
        if (!clean) return;
        const clipped = clean.length > 300 ? `${clean.slice(0, 300)}...` : clean;
        if (!seen.has(clipped)) {
          seen.add(clipped);
          pending.push(clipped);
        }
      };

      const isVisible = (el) => {
        if (!el) return false;
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
          return false;
        }
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };

      const actionBtnRe =
        /^(允许|批准|允许一次|始终允许|总是允许|总是允许此站点|拒绝|不允许|同意|取消请求|Allow|Always\s+allow|Approve|Deny|Reject)/i;

      const panel = document.querySelector(statusSel.panelSurface);
      if (panel) {
        const scroller = panel.querySelector('.group\\/scroller') || panel;
        const historySections = new Set(
          [
            ...panel.querySelectorAll('section[aria-label="批准记录"]'),
            ...panel.querySelectorAll('section[aria-label="Approval history"]'),
            ...panel.querySelectorAll('section[data-pel-impression="status_actioned_approvals_impression"]'),
          ],
        );

        const isInsideHistory = (node) => {
          for (const sec of historySections) {
            if (sec === node || sec.contains(node)) return true;
          }
          return false;
        };

        // 1. Any non-history <section> inside the approvals scroller
        for (const sec of scroller.querySelectorAll('section')) {
          if (isInsideHistory(sec) || !isVisible(sec)) continue;
          const label = sec.getAttribute('aria-label') || '';
          if (label === '批准记录' || label === 'Approval history') continue;
          const text = (sec.innerText || '').trim();
          if (text && !/^(暂无|没有待批准|No pending)/i.test(text)) {
            addItem(text);
          }
        }

        // 2. Any visible pending approve/deny action button outside history section.
        // Walk up to card container (section/article/li) to avoid duplicate bare button labels.
        const matchedCards = new Set();
        for (const btn of scroller.querySelectorAll('button, [role="button"]')) {
          if (isInsideHistory(btn) || !isVisible(btn)) continue;
          const label = (btn.getAttribute('aria-label') || '').trim();
          const txt = (btn.innerText || btn.textContent || '').trim();
          if (actionBtnRe.test(txt) || actionBtnRe.test(label)) {
            const card = btn.closest('section, article, li, [role="listitem"]');
            if (card) {
              if (!matchedCards.has(card)) {
                matchedCards.add(card);
                addItem((card.innerText || txt || label).trim());
              }
            } else if (pending.length === 0) {
              // Fallback only if no structured card summary was already extracted.
              addItem(txt || label);
            }
          }
        }
      }

      // 3. Scan inline approval cards rendered inside the chat column / composer dock
      // (strictly read-only; detects live cards like '允许 / 总是允许此站点 / 拒绝').
      const inlineApprovalButtons = [
        ...document.querySelectorAll('button, [role="button"]'),
      ].filter((btn) => {
        if (panel && panel.contains(btn)) return false;
        if (!isVisible(btn)) return false;
        const txt = (btn.innerText || btn.textContent || '').trim();
        const label = (btn.getAttribute('aria-label') || '').trim();
        return /^(允许|批准|总是允许|总是允许此站点|Always\s+allow|Approve|Allow)$/i.test(txt || label);
      });
      if (inlineApprovalButtons.length > 0 && pending.length === 0) {
        const btn = inlineApprovalButtons[0];
        let container = btn.parentElement;
        while (container && container.parentElement && (container.innerText || '').trim().length < 40) {
          container = container.parentElement;
        }
        const summary = (container?.innerText || btn.innerText || '').trim();
        if (
          summary &&
          /(拒绝|Deny|Reject|批准|审核|允许.+登录|预存登录|Approve|Allow)/i.test(summary)
        ) {
          addItem(`[对话内待审批] ${summary}`);
        }
      }

      // 4. Check chat browser task banner host for interactive approval/login cards
      const bannerHost = document.querySelector(statusSel.browserBannerHost);
      if (bannerHost && isVisible(bannerHost)) {
        const bannerText = (bannerHost.innerText || '').trim();
        if (
          bannerText &&
          /(批准|允许|拒绝|登录|接管|验证码|Approve|Allow|Deny|Sign in|Log in|Take over)/i.test(
            bannerText,
          )
        ) {
          addItem(`[浏览器任务提示] ${bannerText}`);
        }
      }

      return pending;
    },
    { statusSel: SELECTORS.status, chatSel: SELECTORS.chat },
  );
}

async function readRecentActivity(page, limit = 8) {
  await ensureStatusPanelOpen(page);

  const tabState = await page.evaluate(
    ({ statusSel }) => {
      const btn = document.querySelector(statusSel.activityTab);
      if (!btn) return { exists: false, pressed: false };
      return { exists: true, pressed: btn.getAttribute('aria-pressed') === 'true' };
    },
    { statusSel: SELECTORS.status },
  );

  if (tabState.exists && !tabState.pressed) {
    try {
      await page.click(SELECTORS.status.activityTab, { label: 'read muse activity log' });
      await page.waitForTimeout(500);
    } catch {
      return [];
    }
  }

  return await page.evaluate(
    ({ statusSel, maxItems }) => {
      const panel = document.querySelector(statusSel.panelSurface);
      if (!panel) return [];
      const scroller = panel.querySelector('.group\\/scroller') || panel;
      const items = [];
      const seen = new Set();
      for (const btn of scroller.querySelectorAll('button')) {
        const text = (btn.innerText || '').replace(/\s+/g, ' ').trim();
        if (!text || text.length < 2) continue;
        if (/^(今天|昨天|Today|Yesterday|\d+项预定任务|\d+\s+scheduled|动态|批准|身份|关闭面板|Activity|Approvals|Identity|Close\s+panel)$/iu.test(text)) continue;
        if (!seen.has(text)) {
          seen.add(text);
          items.push(text.length > 200 ? `${text.slice(0, 200)}...` : text);
          if (items.length >= maxItems) break;
        }
      }
      return items;
    },
    { statusSel: SELECTORS.status, maxItems: limit },
  );
}

/**
 * Full read-only inspection of current muse.ai page state.
 */
async function inspectPageState(page, { scanApprovalsTab = false, readActivity = false } = {}) {
  const base = await page.evaluate(
    ({ authSel, statusSel, chatSel, composerSel }) => {
      const url = location.href;
      const loggedOutUrl = /\/(login|signin|auth)\b|auth\.meta\.com|facebook\.com\/login/i.test(url);
      const hasShell = Boolean(document.querySelector(authSel.fullPageShell));
      const hasTextarea = Boolean(
        document.querySelector(composerSel.textarea) ||
          document.querySelector(composerSel.textareaFallback),
      );
      const hasLoginInput = Boolean(
        document.querySelector(authSel.loginPasswordInput) ||
          document.querySelector(authSel.loginEmailInput),
      );
      const isLoggedIn = !loggedOutUrl && hasShell && hasTextarea && !hasLoginInput;
      if (!isLoggedIn) {
        return {
          isLoggedIn: false,
          url,
          agentName: null,
          statusText: '',
          isGenerating: false,
          approvalsBadgeHint: false,
          bannerApprovals: [],
          assistantMessages: [],
          isMainChat: false,
          routeKey: null,
          pageTitle: document.title || '',
        };
      }

      // Agent name & status
      let agentName = null;
      let statusText = '';
      const nameEl = document.querySelector(statusSel.agentNameInPanel);
      if (nameEl) {
        agentName = (nameEl.textContent || '').trim() || null;
        const parent = nameEl.parentElement;
        if (parent) {
          const siblingTitled = [...parent.querySelectorAll('span[title]')].find(
            (el) => !nameEl.contains(el) && el.textContent?.trim() && el.textContent.trim() !== agentName,
          );
          if (siblingTitled) {
            statusText = (siblingTitled.getAttribute('title') || siblingTitled.textContent || '').trim();
          } else {
            const lines = (parent.innerText || '')
              .split(/\r?\n/)
              .map((l) => l.trim())
              .filter(Boolean);
            if (lines.length >= 2) {
              statusText = lines[1];
            }
          }
        }
      }

      const pill = document.querySelector(statusSel.statusPill);
      if (!agentName && pill) {
        agentName =
          pill.getAttribute('aria-label')?.trim() ||
          pill.querySelector('span[title]')?.textContent?.trim() ||
          (pill.innerText || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)[0] ||
          null;
      }

      if (!statusText) {
        const announcer = document.querySelector(statusSel.statusAnnouncer);
        const rawAnnouncer = (announcer?.textContent || '').trim();
        if (rawAnnouncer) {
          statusText =
            agentName && rawAnnouncer.startsWith(agentName)
              ? rawAnnouncer.slice(agentName.length).trim()
              : rawAnnouncer;
        }
      }

      if (!statusText && pill) {
        const pillLines = (pill.innerText || '')
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        if (pillLines.length >= 2) {
          statusText = pillLines[1];
        }
      }

      // Generating / streaming detection
      const isStreaming = Boolean(document.querySelector(chatSel.streamingActive));
      const isVisible = (el) => {
        if (!el) return false;
        const st = window.getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden') return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const stopTextRe = /(停止任务|停止生成|停止|Stop\s*task|Stop)/i;
      const isStopButtonEl = (sel, el) => {
        if (!el || el.disabled || !isVisible(el)) return false;
        if (sel.includes('hatch-browser-task-banner-host')) {
          const t = (el.innerText || el.getAttribute('aria-label') || '').trim();
          return stopTextRe.test(t);
        }
        return true;
      };
      const hasStopButton = composerSel.stopCandidates.some((sel) =>
        [...document.querySelectorAll(sel)].some((el) => isStopButtonEl(sel, el)),
      );

      // Detect active floating browser-task banner (e.g., "浏览器 等待搜索结果加载 停止任务")
      let browserTaskActive = false;
      let browserTaskText = '';
      const bannerApprovals = [];
      const bannerHost = document.querySelector(statusSel.browserBannerHost);
      if (bannerHost && isVisible(bannerHost)) {
        const bannerText = (bannerHost.innerText || '').replace(/\s+/g, ' ').trim();
        browserTaskText = bannerText;
        const bannerHasStop = [...bannerHost.querySelectorAll('button')].some(
          (b) => !b.disabled && isVisible(b) && stopTextRe.test((b.innerText || b.getAttribute('aria-label') || '').trim()),
        );
        if (bannerHasStop || (bannerText && /(等待|正在|加载|搜索|执行|running|waiting|loading|searching)/i.test(bannerText))) {
          browserTaskActive = true;
        }
        if (
          bannerText &&
          /(批准|允许|拒绝|登录|接管|验证码|Approve|Allow|Deny|Sign in|Log in|Take over)/i.test(
            bannerText,
          )
        ) {
          bannerApprovals.push(`[浏览器任务提示] ${bannerText.slice(0, 300)}`);
        }
      }

      const isGenerating = isStreaming || hasStopButton || browserTaskActive;
      if (browserTaskActive && (!statusText || /(空闲|已连接|idle|connected|ready)/i.test(statusText))) {
        statusText = browserTaskText.slice(0, 80) || '浏览器任务运行中';
      }

      // Passive approval badge hint
      let approvalsBadgeHint = false;
      const approvalsBtn = document.querySelector(statusSel.approvalsTab);
      if (approvalsBtn) {
        const badgeText = (approvalsBtn.innerText || '').trim();
        if (badgeText.length > 0 || approvalsBtn.children.length > 1) {
          approvalsBadgeHint = true;
        }
      }

      // Unwrap Meta redirector links (https://l.meta.ai/?u=...)
      const unwrapHref = (rawHref) => {
        if (!rawHref) return null;
        try {
          const parsed = new URL(rawHref, location.href);
          if (parsed.hostname === 'l.meta.ai') {
            const target = parsed.searchParams.get('u');
            if (target && /^https?:\/\//i.test(target)) {
              return target;
            }
          }
          if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
            return parsed.href;
          }
        } catch {
          return null;
        }
        return null;
      };

      // Extract assistant messages cleanly (excluding sibling hover action buttons)
      const assistantNodes = [...document.querySelectorAll(chatSel.assistantMessage)];
      const assistantMessages = assistantNodes.map((node) => {
        const id = node.getAttribute('data-message-id') || null;
        const body = node.querySelector(chatSel.assistantBody);
        let text = '';
        const links = [];
        const seenLinks = new Set();

        if (body) {
          text = (body.innerText || body.textContent || '').trim();
          for (const a of body.querySelectorAll('a[href]')) {
            const unwrapped = unwrapHref(a.getAttribute('href') || a.href);
            if (unwrapped && !seenLinks.has(unwrapped)) {
              seenLinks.add(unwrapped);
              links.push(unwrapped);
            }
          }
        } else {
          // Off-screen virtualized older message fallback
          const surrogate = node.querySelector(chatSel.assistantSurrogate);
          text = (surrogate?.textContent || '').trim().replace(/^助手消息：/, '').trim();
        }

        return { id, text, links };
      });

      // Route / main chat vs sidechat metadata
      const routeKey = document.querySelector(chatSel.routeKey)?.getAttribute('data-hatch-route-key') || null;
      let entryPoint = null;
      const entryEl = document.querySelector(chatSel.entryPoint);
      if (entryEl) {
        try {
          entryPoint = JSON.parse(entryEl.getAttribute('data-hatch-link-entry-point') || 'null');
        } catch {
          entryPoint = null;
        }
      }
      const hasBackToMain = Boolean(document.querySelector(chatSel.backToMainButton));
      const isMainChat =
        routeKey === 'main' ||
        entryPoint?.is_primary_thread === true ||
        (!hasBackToMain && /^https:\/\/muse\.ai\/?(\?.*)?$/i.test(url));

      // Attempt to read visible sidechat title from header/document.title
      let detectedTitle = null;
      const docTitle = (document.title || '').trim().replace(/\s*[-|·]\s*Muse$/i, '').trim();
      if (
        docTitle &&
        !/^(Muse|Meta Muse|聊天|新旁聊|旁聊)$/i.test(docTitle) &&
        (!agentName || docTitle !== agentName)
      ) {
        detectedTitle = docTitle;
      }

      return {
        isLoggedIn: true,
        url,
        agentName,
        statusText,
        isGenerating,
        approvalsBadgeHint,
        bannerApprovals,
        assistantMessages,
        isMainChat,
        routeKey,
        detectedTitle,
      };
    },
    {
      authSel: SELECTORS.auth,
      statusSel: SELECTORS.status,
      chatSel: SELECTORS.chat,
      composerSel: SELECTORS.composer,
    },
  );

  if (!base.isLoggedIn) {
    return {
      ...base,
      pendingApprovals: [],
      activity: [],
    };
  }

  let pendingApprovals = [...base.bannerApprovals];
  if (scanApprovalsTab || base.approvalsBadgeHint) {
    const scanned = await scanApprovalsReadOnly(page);
    for (const item of scanned) {
      if (!pendingApprovals.includes(item)) {
        pendingApprovals.push(item);
      }
    }
  }

  const activity = readActivity ? await readRecentActivity(page) : [];

  return {
    ...base,
    pendingApprovals,
    activity,
  };
}

async function openSidechatsSidebar(page) {
  const alreadyOpen = await page.evaluate(
    (sel) => Boolean(document.querySelector(sel)),
    SELECTORS.sidechat.sidebarContent,
  );
  if (alreadyOpen) return true;

  const hasTrigger = await page.evaluate(
    (sel) => Boolean(document.querySelector(sel)),
    SELECTORS.sidechat.switcherTrigger,
  );
  if (!hasTrigger) return false;

  await page.click(SELECTORS.sidechat.switcherTrigger, { label: 'open sidechats sidebar' });
  const start = Date.now();
  while (Date.now() - start < 5000) {
    const open = await page.evaluate(
      (sel) => Boolean(document.querySelector(sel)),
      SELECTORS.sidechat.sidebarContent,
    );
    if (open) {
      await page.waitForTimeout(500);
      return true;
    }
    await page.waitForTimeout(200);
  }
  return false;
}

async function extractSidebarSidechats(page) {
  return await page.evaluate(
    ({ sidechatSel }) => {
      const nav = document.querySelector(sidechatSel.sidebarNav);
      if (!nav) return [];
      if (nav.querySelector('[data-slot="null-state"]')) return [];

      const items = [];
      const seen = new Set();
      const links = [...nav.querySelectorAll('a[href*="/thread/"]')];

      for (const link of links) {
        const href = link.href || link.getAttribute('href') || '';
        if (!href || href.endsWith('/thread/new')) continue;
        let absUrl = href;
        try {
          absUrl = new URL(href, location.href).href;
        } catch {
          // keep raw
        }
        const m = absUrl.match(/\/thread\/([^/?#]+)/i);
        const id = m?.[1] || absUrl;
        if (seen.has(id)) continue;
        seen.add(id);

        const rawText = (link.innerText || link.textContent || '')
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        const title = rawText[0] || link.getAttribute('aria-label') || id;

        items.push({
          id,
          title,
          url: absUrl,
          status: 'idle',
          updatedAt: null,
        });
      }

      // Fallback if sidechat entries render as buttons without <a href="/thread/...">
      if (items.length === 0) {
        const ignoreRe = /^(新旁聊|New\s+side\s+chat|搜索|Search|保持显示聊天面板|Keep\s+sidebar\s+open|显示已归档的聊天|Show\s+archived\s+chats|关闭|Close|返回|Back|更多选项|More\s+options)$/iu;
        const buttons = [...nav.querySelectorAll('button, [role="button"]')];
        for (const btn of buttons) {
          if (btn.closest('[data-testid="hatch-chat-search-toolbar"]')) continue;
          if (btn.matches('[data-testid="hatch-side-chats-options"]')) continue;
          const lines = (btn.innerText || btn.textContent || '')
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean);
          const title = lines[0] || '';
          if (!title || ignoreRe.test(title)) continue;
          if (seen.has(title)) continue;
          seen.add(title);
          items.push({
            id: title,
            title,
            url: null,
            status: 'idle',
            updatedAt: null,
          });
        }
      }

      return items;
    },
    { sidechatSel: SELECTORS.sidechat },
  );
}

/**
 * Navigate to either a new sidechat, an existing sidechat (cold-reattach), or main chat.
 * Strict anti-goal: NEVER silently fall back to main chat when useMainChat is false!
 */
async function navigateToTargetChat(page, { museUrl, useMainChat, targetSidechat, createNew }) {
  if (useMainChat) {
    await page.goto(museUrl, { timeout: 30_000 });
    return await waitForPageReady(page);
  }

  // Reattach to existing sidechat by saved URL or sidebar search
  if (!createNew && targetSidechat) {
    if (isPersistedThreadUrl(targetSidechat.url)) {
      await page.goto(targetSidechat.url, { timeout: 30_000 });
      const ready = await waitForPageReady(page);
      if (!ready.isLoggedIn) return ready;
      const check = await inspectPageState(page);
      const landedId = extractThreadIdFromUrl(check.url);
      if (!check.isMainChat && (!targetSidechat.id || landedId === targetSidechat.id)) {
        return { isLoggedIn: true };
      }
    }

    // Fallback: open sidebar on main page and locate by id/url/title
    await page.goto(museUrl, { timeout: 30_000 });
    const ready = await waitForPageReady(page);
    if (!ready.isLoggedIn) return ready;

    const opened = await openSidechatsSidebar(page);
    if (!opened) {
      throw new Error('Could not open muse.ai sidechats sidebar to reattach sidechat');
    }

    const list = await extractSidebarSidechats(page);
    const needleId = targetSidechat.id?.toLowerCase();
    const needleTitle = targetSidechat.title?.toLowerCase();
    const match =
      list.find((item) => needleId && item.id.toLowerCase() === needleId) ||
      list.find((item) => targetSidechat.url && item.url === targetSidechat.url) ||
      list.find((item) => needleTitle && item.title.toLowerCase() === needleTitle) ||
      list.find((item) => needleTitle && item.title.toLowerCase().includes(needleTitle));

    if (!match) {
      throw new Error(
        `Could not locate saved sidechat "${targetSidechat.title || targetSidechat.id}" on muse.ai`,
      );
    }

    if (match.url) {
      await page.goto(match.url, { timeout: 30_000 });
    } else {
      let clicked = false;
      for (const navLabel of ['旁聊', 'Side chats']) {
        try {
          await page.click(
            `nav[aria-label="${navLabel}"] button:has-text(${JSON.stringify(match.title)})`,
            { label: 'open saved muse sidechat' },
          );
          clicked = true;
          break;
        } catch {
          // Try next locale sidebar label.
        }
      }
      if (!clicked) {
        throw new Error(`Could not click saved sidechat "${match.title}" in sidebar`);
      }
    }
    return await waitForPageReady(page, { waitWarmupMs: 5000 });
  }

  // Create new dedicated sidechat: primary direct route https://muse.ai/thread/new
  await page.goto(SELECTORS.sidechat.newThreadUrl, { timeout: 30_000 });
  const ready = await waitForPageReady(page);
  if (!ready.isLoggedIn) return ready;

  const check = await inspectPageState(page);
  if (!check.isMainChat) {
    return { isLoggedIn: true };
  }

  // Fallback UI path: open sidebar and click '新旁聊' / 'New side chat'
  const opened = await openSidechatsSidebar(page);
  if (opened) {
    for (const btnSel of [SELECTORS.sidechat.newSidechatButton, SELECTORS.sidechat.newSidechatButtonAlt]) {
      try {
        await page.click(btnSel, { label: 'create new muse sidechat' });
        await page.waitForTimeout(1000);
        const after = await inspectPageState(page);
        if (!after.isMainChat) {
          return { isLoggedIn: true };
        }
      } catch {
        // Try alternate locale selector or fall through.
      }
    }
  }

  throw new Error('Failed to open a dedicated sidechat on muse.ai; refusing to send into main chat.');
}

async function uploadFilesAndWaitMounted(page, files) {
  if (!Array.isArray(files) || files.length === 0) return;

  const initialCount = await page.evaluate(
    ({ composerSel }) =>
      document.querySelectorAll(composerSel.removeAttachmentButton).length ||
      document.querySelectorAll(composerSel.removeAttachmentButtonAlt).length,
    { composerSel: SELECTORS.composer },
  );

  const normalizedPaths = files.map((f) => toForwardSlash(f));
  await page.setInputFiles(SELECTORS.composer.fileInput, normalizedPaths);

  const expectedCount = initialCount + files.length;
  const start = Date.now();
  while (Date.now() - start < 20_000) {
    const mounted = await page.evaluate(
      ({ composerSel }) => {
        const primary = document.querySelectorAll(composerSel.removeAttachmentButton).length;
        const alt = document.querySelectorAll(composerSel.removeAttachmentButtonAlt).length;
        return Math.max(primary, alt);
      },
      { composerSel: SELECTORS.composer },
    );
    if (mounted >= expectedCount) {
      return;
    }
    await page.waitForTimeout(300);
  }

  throw new Error(`Timed out waiting for ${files.length} uploaded file(s) to mount in composer`);
}

async function fillAndSubmitPrompt(page, prompt) {
  const textareaSelector = await page.evaluate(
    ({ composerSel }) => {
      if (document.querySelector(composerSel.textarea)) return composerSel.textarea;
      if (document.querySelector(composerSel.textareaFallback)) return composerSel.textareaFallback;
      return null;
    },
    { composerSel: SELECTORS.composer },
  );

  if (!textareaSelector) {
    throw new Error('Muse composer textarea not found');
  }

  await page.fill(textareaSelector, prompt);

  // Wait for send button to become mounted & enabled
  const start = Date.now();
  let sendSel = null;
  while (Date.now() - start < 10_000) {
    sendSel = await page.evaluate(
      ({ composerSel }) => {
        const candidates = [composerSel.sendButton, composerSel.sendButtonAlt];
        for (const sel of candidates) {
          const btn = document.querySelector(sel);
          if (btn && !btn.disabled) {
            const rect = btn.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) return sel;
          }
        }
        return null;
      },
      { composerSel: SELECTORS.composer },
    );
    if (sendSel) break;
    await page.waitForTimeout(200);
  }

  if (!sendSel) {
    throw new Error('Muse send button did not become enabled after filling prompt');
  }

  await page.click(sendSel, { label: 'send prompt to muse' });
  await page.waitForTimeout(1200);
}

function updateSidechatIdentity(current, obs, { fallbackTitle = null, useMainChat = false } = {}) {
  const url = obs?.url || current?.url || null;
  const threadId = extractThreadIdFromUrl(url);
  let id = current?.id || null;

  if (useMainChat) {
    id = 'main';
  } else if (threadId && (!id || id.startsWith('draft-'))) {
    id = threadId;
  } else if (!id) {
    id = threadId || `draft-${Date.now().toString(36)}`;
  }

  const title =
    obs?.detectedTitle ||
    current?.title ||
    fallbackTitle ||
    (useMainChat ? '主聊天' : threadId ? `旁聊 ${threadId.slice(0, 8)}` : '新旁聊');

  return {
    id,
    title,
    url,
  };
}

/**
 * Shared bounded polling loop used by send, poll, and resume.
 */
async function runPollLoop({
  page,
  task,
  baselineCount,
  baselineLastHash,
  waitMs,
  pollIntervalMs = 2500,
  stableSamples = 2,
  screenshotOnDone = false,
  screenshotsDir = null,
  sidechat,
  useMainChat = false,
  fallbackTitle = null,
  startedAt = Date.now(),
}) {
  let prevCandidateText = '';
  let stableHits = 0;
  let currentSidechat = sidechat;
  const loopStart = Date.now();
  let tick = 0;

  while (true) {
    tick += 1;
    const scanApprovalsNow = tick === 1 || tick % 3 === 0;
    const obs = await inspectPageState(page, {
      scanApprovalsTab: scanApprovalsNow,
      readActivity: false,
    });

    currentSidechat = updateSidechatIdentity(currentSidechat, obs, {
      fallbackTitle,
      useMainChat,
    });

    const evalRes = evaluatePollSnapshot({
      baselineCount,
      baselineLastHash,
      assistantMessages: obs.assistantMessages,
      statusText: obs.statusText,
      isGenerating: obs.isGenerating,
      pendingApprovals: obs.pendingApprovals,
      isLoggedIn: obs.isLoggedIn,
      prevCandidateText,
      stableHits,
      requiredStableHits: stableSamples,
    });

    // Priority 1: Login expired -> screenshot + handOff (NEVER finish!)
    if (evalRes.status === STATUSES.NEEDS_LOGIN) {
      const screenshotPath = await captureScreenshot(page, screenshotsDir, 'needs-login');
      await task.handOff();
      return {
        ok: true,
        status: STATUSES.NEEDS_LOGIN,
        spaceId: task.spaceId,
        sidechat: currentSidechat,
        baselineCount,
        baselineLastHash,
        reply: '',
        links: [],
        activity: [],
        approvals: [],
        screenshotPath,
        elapsedMs: Date.now() - startedAt,
        reason: 'muse.ai 登录态已失效，已交接给用户手动登录。',
      };
    }

    // Priority 2: Sentinel pending approval -> screenshot + handOff (NEVER click approve/deny, NEVER finish!)
    if (evalRes.status === STATUSES.NEEDS_APPROVAL) {
      const screenshotPath = await captureScreenshot(page, screenshotsDir, 'needs-approval');
      await task.handOff();
      return {
        ok: true,
        status: STATUSES.NEEDS_APPROVAL,
        spaceId: task.spaceId,
        sidechat: currentSidechat,
        baselineCount,
        baselineLastHash,
        reply: evalRes.reply,
        links: evalRes.links,
        activity: [],
        approvals: obs.pendingApprovals,
        screenshotPath,
        elapsedMs: Date.now() - startedAt,
        reason: 'Muse 存在待批准的 Sentinel 请求，已交接给用户在「批准」面板手动确认。',
      };
    }

    // Completion check: verify approvals tab one final time before closing!
    if (evalRes.status === STATUSES.DONE) {
      if (!scanApprovalsNow) {
        const finalApprovals = await scanApprovalsReadOnly(page);
        if (hasPendingApprovals(finalApprovals)) {
          const screenshotPath = await captureScreenshot(page, screenshotsDir, 'needs-approval');
          await task.handOff();
          return {
            ok: true,
            status: STATUSES.NEEDS_APPROVAL,
            spaceId: task.spaceId,
            sidechat: currentSidechat,
            baselineCount,
            baselineLastHash,
            reply: evalRes.reply,
            links: evalRes.links,
            activity: [],
            approvals: finalApprovals,
            screenshotPath,
            elapsedMs: Date.now() - startedAt,
            reason: 'Muse 存在待批准的 Sentinel 请求，已交接给用户在「批准」面板手动确认。',
          };
        }
      }

      const screenshotPath = screenshotOnDone
        ? await captureScreenshot(page, screenshotsDir, 'done')
        : null;
      await task.finish({ keep: [] });
      return {
        ok: true,
        status: STATUSES.DONE,
        spaceId: null,
        sidechat: currentSidechat,
        baselineCount,
        baselineLastHash,
        reply: evalRes.reply,
        links: evalRes.links,
        activity: [],
        approvals: [],
        screenshotPath,
        elapsedMs: Date.now() - startedAt,
      };
    }

    prevCandidateText = evalRes.candidateText;
    stableHits = evalRes.stableHits;

    const remainingMs = waitMs - (Date.now() - loopStart);
    if (remainingMs <= 0) {
      const activity = await readRecentActivity(page);
      return {
        ok: true,
        status: STATUSES.RUNNING,
        spaceId: task.spaceId,
        sidechat: currentSidechat,
        baselineCount,
        baselineLastHash,
        reply: evalRes.reply,
        links: evalRes.links,
        activity,
        approvals: [],
        screenshotPath: null,
        elapsedMs: Date.now() - startedAt,
      };
    }

    await page.waitForTimeout(Math.min(pollIntervalMs, Math.max(250, remainingMs)));
  }
}

async function actionDoctor(api, payload) {
  const museUrl = payload.museUrl || 'https://muse.ai/';
  const keep = Boolean(payload.keep);
  const { task } = await acquireTaskSpace(api, { nameTag: 'doctor' });

  try {
    const page = await getOrAdoptPage(task);
    await page.goto(museUrl, { timeout: 30_000 });
    await waitForPageReady(page);

    let obs = await inspectPageState(page, { scanApprovalsTab: true, readActivity: false });
    // Brief re-check on fresh load so async approval cards / browser banners settle before reporting idle.
    if (obs.isLoggedIn && obs.pendingApprovals.length === 0 && !obs.isGenerating) {
      await page.waitForTimeout(800);
      obs = await inspectPageState(page, { scanApprovalsTab: true, readActivity: false });
    }

    const selectors = await page.evaluate(
      ({ authSel, statusSel, chatSel, sidechatSel, composerSel }) => ({
        fullPageShell: Boolean(document.querySelector(authSel.fullPageShell)),
        textarea: Boolean(
          document.querySelector(composerSel.textarea) ||
            document.querySelector(composerSel.textareaFallback),
        ),
        fileInput: Boolean(document.querySelector(composerSel.fileInput)),
        logContainer: Boolean(
          document.querySelector(chatSel.logContainer) ||
            document.querySelector(chatSel.logContainerFallback),
        ),
        statusPill: Boolean(document.querySelector(statusSel.statusPill)),
        panelSurface: Boolean(document.querySelector(statusSel.panelSurface)),
        approvalsTab: Boolean(document.querySelector(statusSel.approvalsTab)),
        switcherTrigger: Boolean(
          document.querySelector(sidechatSel.switcherTrigger) ||
            document.querySelector(sidechatSel.sidebarNav),
        ),
      }),
      {
        authSel: SELECTORS.auth,
        statusSel: SELECTORS.status,
        chatSel: SELECTORS.chat,
        sidechatSel: SELECTORS.sidechat,
        composerSel: SELECTORS.composer,
      },
    );

    const requiredKeys = [
      'fullPageShell',
      'textarea',
      'fileInput',
      'logContainer',
      'statusPill',
      'panelSurface',
      'approvalsTab',
    ];
    const selectorsOk = obs.isLoggedIn && requiredKeys.every((k) => selectors[k] === true);

    let screenshotPath = null;
    if (!obs.isLoggedIn || !selectorsOk) {
      screenshotPath = await captureScreenshot(page, payload.screenshotsDir, 'doctor');
    }

    const spaceId = keep ? task.spaceId : null;
    if (!keep) {
      await task.finish({ keep: [] });
    }

    return {
      ok: Boolean(obs.isLoggedIn && selectorsOk),
      loggedIn: Boolean(obs.isLoggedIn),
      agentName: obs.agentName ?? null,
      statusText: obs.statusText || null,
      isGenerating: Boolean(obs.isGenerating),
      pendingApprovals: obs.pendingApprovals,
      selectorsOk,
      selectors,
      spaceId,
      screenshotPath,
    };
  } catch (err) {
    if (!keep) {
      await safeFinishTask(task);
    }
    throw err;
  }
}

async function actionSidechats(api, payload) {
  const museUrl = payload.museUrl || 'https://muse.ai/';
  const { task } = await acquireTaskSpace(api, { nameTag: 'sidechats' });

  try {
    const page = await getOrAdoptPage(task);
    await page.goto(museUrl, { timeout: 30_000 });
    const ready = await waitForPageReady(page, { waitWarmupMs: 3000 });
    if (!ready.isLoggedIn) {
      await task.finish({ keep: [] });
      return {
        ok: false,
        status: STATUSES.ERROR,
        sidechats: [],
        error: 'muse.ai is not logged in; run doctor or sign in via Ego Lite.',
      };
    }

    await openSidechatsSidebar(page);
    const sidechats = await extractSidebarSidechats(page);
    await task.finish({ keep: [] });

    return {
      ok: true,
      sidechats,
    };
  } catch (err) {
    await safeFinishTask(task);
    throw err;
  }
}

async function actionSend(api, payload) {
  const startedAt = Date.now();
  const museUrl = payload.museUrl || 'https://muse.ai/';
  const useMainChat = Boolean(payload.useMainChat);
  const createNew = !useMainChat && !payload.sidechatId && !payload.targetSidechat;
  const { task } = await acquireTaskSpace(api, { nameTag: 'send' });
  let handedOff = false;
  let submittedSidechat = null;
  let submittedBaselineCount = null;
  let submittedBaselineLastHash = null;

  try {
    const page = await getOrAdoptPage(task);
    await page.goto(museUrl, { timeout: 30_000 });
    const ready = await waitForPageReady(page);

    if (!ready.isLoggedIn) {
      const screenshotPath = await captureScreenshot(page, payload.screenshotsDir, 'needs-login');
      await task.handOff();
      handedOff = true;
      return {
        ok: true,
        status: STATUSES.NEEDS_LOGIN,
        spaceId: task.spaceId,
        sidechat: null,
        reply: '',
        links: [],
        activity: [],
        approvals: [],
        screenshotPath,
        elapsedMs: Date.now() - startedAt,
        reason: 'muse.ai 未登录或登录态已失效，已交接给用户手动登录。',
      };
    }

    // Live single-slot pre-send check BEFORE creating sidechat or sending
    const preObs = await inspectPageState(page, { scanApprovalsTab: true, readActivity: false });

    const preCheck = evaluatePreSendCheck({
      isLoggedIn: preObs.isLoggedIn,
      statusText: preObs.statusText,
      isGenerating: preObs.isGenerating,
      pendingApprovals: preObs.pendingApprovals,
      force: Boolean(payload.force),
      activeTask: null,
    });

    if (!preCheck.allowed) {
      if (preCheck.status === STATUSES.NEEDS_LOGIN || preCheck.status === STATUSES.NEEDS_APPROVAL) {
        const screenshotPath = await captureScreenshot(
          page,
          payload.screenshotsDir,
          preCheck.status === STATUSES.NEEDS_LOGIN ? 'needs-login' : 'needs-approval',
        );
        await task.handOff();
        handedOff = true;
        return {
          ok: true,
          status: preCheck.status,
          spaceId: task.spaceId,
          sidechat: null,
          reply: '',
          links: [],
          activity: [],
          approvals: preObs.pendingApprovals,
          screenshotPath,
          elapsedMs: Date.now() - startedAt,
          reason: preCheck.reason,
        };
      }

      // Busy: close temporary inspection space cleanly without leaking!
      const activity = await readRecentActivity(page, 5);
      await task.finish({ keep: [] });
      return {
        ok: true,
        status: STATUSES.BUSY,
        spaceId: null,
        sidechat: null,
        reply: '',
        links: [],
        activity,
        approvals: [],
        screenshotPath: null,
        elapsedMs: Date.now() - startedAt,
        reason: preCheck.reason,
      };
    }

    // Navigate to dedicated sidechat (or existing sidechat / main chat)
    if (!useMainChat) {
      const navReady = await navigateToTargetChat(page, {
        museUrl,
        useMainChat: false,
        targetSidechat: payload.targetSidechat || (payload.sidechatId ? { id: payload.sidechatId } : null),
        createNew,
      });
      if (!navReady.isLoggedIn) {
        const screenshotPath = await captureScreenshot(page, payload.screenshotsDir, 'needs-login');
        await task.handOff();
        handedOff = true;
        return {
          ok: true,
          status: STATUSES.NEEDS_LOGIN,
          spaceId: task.spaceId,
          sidechat: null,
          reply: '',
          links: [],
          activity: [],
          approvals: [],
          screenshotPath,
          elapsedMs: Date.now() - startedAt,
          reason: 'muse.ai 登录态已失效，已交接给用户手动登录。',
        };
      }
    }

    // Capture baseline BEFORE uploading/sending
    const baselineObs = await inspectPageState(page, { scanApprovalsTab: false, readActivity: false });
    if (!useMainChat && baselineObs.isMainChat) {
      throw new Error('Safety violation prevented: expected sidechat page but landed on main chat.');
    }
    const baselineCount = baselineObs.assistantMessages.length;
    const baselineLastHash =
      baselineCount > 0 ? hashText(baselineObs.assistantMessages[baselineCount - 1].text) : null;

    // Upload files (with UI mount confirmation) then fill & click Send
    if (Array.isArray(payload.files) && payload.files.length > 0) {
      await uploadFilesAndWaitMounted(page, payload.files);
    }
    await fillAndSubmitPrompt(page, payload.prompt);

    const postSendObs = await inspectPageState(page, { scanApprovalsTab: false, readActivity: false });
    const initialSidechat = updateSidechatIdentity(
      payload.targetSidechat
        ? {
            id: payload.targetSidechat.id,
            title: payload.targetSidechat.title || payload.sidechatTitleHint || null,
            url: payload.targetSidechat.url || null,
          }
        : {
            id: payload.sidechatId || null,
            title: payload.sidechatTitleHint || null,
            url: null,
          },
      postSendObs,
      { fallbackTitle: payload.sidechatTitleHint, useMainChat },
    );

    submittedBaselineCount = baselineCount;
    submittedBaselineLastHash = baselineLastHash;
    submittedSidechat = initialSidechat;

    return await runPollLoop({
      page,
      task,
      baselineCount,
      baselineLastHash,
      waitMs: payload.waitMs ?? 90_000,
      pollIntervalMs: payload.pollIntervalMs ?? 2500,
      stableSamples: payload.stableSamples ?? 2,
      screenshotOnDone: Boolean(payload.screenshotOnDone),
      screenshotsDir: payload.screenshotsDir,
      sidechat: initialSidechat,
      useMainChat,
      fallbackTitle: payload.sidechatTitleHint,
      startedAt,
    });
  } catch (err) {
    if (!handedOff) {
      let screenshotPath = null;
      try {
        const pages = await task.pages();
        if (pages[0]) {
          screenshotPath = await captureScreenshot(pages[0], payload.screenshotsDir, 'error');
        }
      } catch {
        // Ignore screenshot failure during error cleanup.
      }
      await safeFinishTask(task);
      const errResult = {
        ok: false,
        status: STATUSES.ERROR,
        spaceId: null,
        sidechat: submittedSidechat,
        reply: '',
        links: [],
        activity: [],
        approvals: [],
        screenshotPath,
        elapsedMs: Date.now() - startedAt,
        error: err?.message || String(err),
      };
      if (submittedBaselineCount !== null) {
        errResult.baselineCount = submittedBaselineCount;
        errResult.baselineLastHash = submittedBaselineLastHash;
      }
      return errResult;
    }
    throw err;
  }
}

async function actionPollOrResume(api, payload, { isResume = false } = {}) {
  const startedAt = Date.now();
  const museUrl = payload.museUrl || 'https://muse.ai/';
  const targetSidechat = payload.targetSidechat || null;
  const { task, created } = await acquireTaskSpace(api, {
    spaceId: payload.spaceId ?? null,
    nameTag: isResume ? 'resume' : 'poll',
    preferTakeOver: isResume,
  });

  try {
    const page = await getOrAdoptPage(task, { preferUserPage: isResume });

    // Cold-reattach when original TaskSpace was closed/gone, or tab is blank/off-origin
    const currentUrl = await page.url().catch(() => '');
    const onMuse = typeof currentUrl === 'string' && /^https:\/\/muse\.ai\b/i.test(currentUrl);

    if (created || !onMuse) {
      if (targetSidechat) {
        const useMain = targetSidechat.id === 'main';
        const ready = await navigateToTargetChat(page, {
          museUrl,
          useMainChat: useMain,
          targetSidechat,
          createNew: false,
        });
        if (!ready.isLoggedIn) {
          const screenshotPath = await captureScreenshot(page, payload.screenshotsDir, 'needs-login');
          await task.handOff();
          return {
            ok: true,
            status: STATUSES.NEEDS_LOGIN,
            spaceId: task.spaceId,
            sidechat: targetSidechat,
            baselineCount: payload.baselineCount ?? 0,
            baselineLastHash: payload.baselineLastHash ?? null,
            reply: '',
            links: [],
            activity: [],
            approvals: [],
            screenshotPath,
            elapsedMs: Date.now() - startedAt,
            reason: 'muse.ai 登录态已失效，已交接给用户手动登录。',
          };
        }
      } else {
        await page.goto(museUrl, { timeout: 30_000 });
        await waitForPageReady(page);
      }
    } else {
      await waitForPageReady(page, { maxWaitMs: 6000, waitWarmupMs: 4000 });
    }

    const initialSidechat = targetSidechat
      ? { id: targetSidechat.id, title: targetSidechat.title ?? null, url: targetSidechat.url ?? null }
      : null;

    return await runPollLoop({
      page,
      task,
      baselineCount: Number.isInteger(payload.baselineCount) ? payload.baselineCount : 0,
      baselineLastHash: payload.baselineLastHash ?? null,
      waitMs: payload.waitMs ?? 90_000,
      pollIntervalMs: payload.pollIntervalMs ?? 2500,
      stableSamples: payload.stableSamples ?? 2,
      screenshotOnDone: Boolean(payload.screenshotOnDone),
      screenshotsDir: payload.screenshotsDir,
      sidechat: initialSidechat,
      useMainChat: targetSidechat?.id === 'main',
      fallbackTitle: targetSidechat?.title ?? null,
      startedAt,
    });
  } catch (err) {
    let screenshotPath = null;
    try {
      const pages = await task.pages();
      if (pages[0]) {
        screenshotPath = await captureScreenshot(pages[0], payload.screenshotsDir, 'error');
      }
    } catch {
      // Ignore screenshot error.
    }
    if (created) {
      await safeFinishTask(task);
    }
    return {
      ok: false,
      status: STATUSES.ERROR,
      spaceId: created ? null : task.spaceId,
      sidechat: targetSidechat,
      reply: '',
      links: [],
      activity: [],
      approvals: [],
      screenshotPath,
      elapsedMs: Date.now() - startedAt,
      error: err?.message || String(err),
    };
  }
}

async function actionStop(api, payload) {
  const startedAt = Date.now();
  const museUrl = payload.museUrl || 'https://muse.ai/';
  const targetSidechat = payload.targetSidechat || null;
  const waitMs = payload.waitMs ?? 20_000;
  const pollIntervalMs = payload.pollIntervalMs ?? 2500;
  const { task, created } = await acquireTaskSpace(api, {
    spaceId: payload.spaceId ?? null,
    nameTag: 'stop',
  });

  try {
    const page = await getOrAdoptPage(task);
    const currentUrl = await page.url().catch(() => '');
    const onMuse = typeof currentUrl === 'string' && /^https:\/\/muse\.ai\b/i.test(currentUrl);

    if (created || !onMuse) {
      if (targetSidechat) {
        await navigateToTargetChat(page, {
          museUrl,
          useMainChat: targetSidechat.id === 'main',
          targetSidechat,
          createNew: false,
        });
      } else {
        await safeFinishTask(task);
        return {
          ok: false,
          status: STATUSES.ERROR,
          spaceId: null,
          sidechat: null,
          reply: '',
          links: [],
          activity: [],
          approvals: [],
          screenshotPath: null,
          elapsedMs: Date.now() - startedAt,
          error:
            'Requested spaceId no longer exists and no sidechat target was specified; refusing to send stop instruction to main chat.',
        };
      }
    } else {
      await waitForPageReady(page, { maxWaitMs: 6000, waitWarmupMs: 4000 });
    }

    let obs = await inspectPageState(page, { scanApprovalsTab: true, readActivity: false });
    // Brief re-check on fresh load so async approval cards / browser banners settle before reporting idle.
    if (obs.isLoggedIn && obs.pendingApprovals.length === 0 && !obs.isGenerating) {
      await page.waitForTimeout(800);
      obs = await inspectPageState(page, { scanApprovalsTab: true, readActivity: false });
    }
    const currentSidechat = updateSidechatIdentity(
      targetSidechat ? { id: targetSidechat.id, title: targetSidechat.title, url: targetSidechat.url } : null,
      obs,
      { useMainChat: targetSidechat?.id === 'main' },
    );

    if (!obs.isLoggedIn) {
      const screenshotPath = await captureScreenshot(page, payload.screenshotsDir, 'needs-login');
      await task.handOff();
      return {
        ok: true,
        status: STATUSES.NEEDS_LOGIN,
        spaceId: task.spaceId,
        sidechat: currentSidechat,
        reply: '',
        links: [],
        activity: [],
        approvals: [],
        screenshotPath,
        elapsedMs: Date.now() - startedAt,
        reason: 'muse.ai 未登录，无法远程中止任务，已交接给用户处理。',
      };
    }

    // NEVER click Sentinel approve/deny buttons!
    if (hasPendingApprovals(obs.pendingApprovals)) {
      const screenshotPath = await captureScreenshot(page, payload.screenshotsDir, 'stop-needs-approval');
      await task.handOff();
      return {
        ok: true,
        status: STATUSES.NEEDS_APPROVAL,
        spaceId: task.spaceId,
        sidechat: currentSidechat,
        reply: '',
        links: [],
        activity: [],
        approvals: obs.pendingApprovals,
        screenshotPath,
        elapsedMs: Date.now() - startedAt,
        reason: 'Muse 正等待 Sentinel 审批；驱动绝不代点批准/拒绝，请在 Ego Lite 的「批准」面板手动点「拒绝」或取消。',
      };
    }

    // Already idle -> cleanly close TaskSpace and report stopped
    if (!obs.isGenerating && isStatusIdle(obs.statusText)) {
      await task.finish({ keep: [] });
      return {
        ok: true,
        status: STATUSES.STOPPED,
        spaceId: null,
        sidechat: currentSidechat,
        reply: 'Muse 当前已处于空闲状态，无需额外中止操作。',
        links: [],
        activity: [],
        approvals: [],
        screenshotPath: null,
        elapsedMs: Date.now() - startedAt,
      };
    }

    // Try visible Stop button first (including floating browser-task banner); else send STOP_INSTRUCTION
    const stopBtnSelector = await page.evaluate(
      ({ composerSel }) => {
        const stopTextRe = /(停止任务|停止生成|停止|Stop\s*task|Stop)/i;
        for (const sel of composerSel.stopCandidates) {
          const matches = [...document.querySelectorAll(sel)];
          for (const el of matches) {
            if (!el || el.disabled) continue;
            const st = window.getComputedStyle(el);
            if (st.display === 'none' || st.visibility === 'hidden') continue;
            const r = el.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) continue;
            if (sel.includes('hatch-browser-task-banner-host')) {
              const textContent = (el.innerText || '').trim();
              const ariaLabel = (el.getAttribute('aria-label') || '').trim();
              if (!stopTextRe.test(textContent || ariaLabel)) continue;
              if (textContent && stopTextRe.test(textContent)) {
                return `css=[data-testid="hatch-browser-task-banner-host"] button:text-is(${JSON.stringify(textContent)})`;
              }
              return `css=[data-testid="hatch-browser-task-banner-host"] button[aria-label=${JSON.stringify(ariaLabel)}]`;
            }
            return sel;
          }
        }
        return null;
      },
      { composerSel: SELECTORS.composer },
    );

    if (stopBtnSelector) {
      await page.click(stopBtnSelector, { label: 'stop muse running task' });
      await page.waitForTimeout(800);
    } else if (payload.stopInstruction) {
      await fillAndSubmitPrompt(page, payload.stopInstruction);
    }

    // Brief poll to confirm Muse returns to idle
    const stopStart = Date.now();
    let lastObs = obs;
    while (Date.now() - stopStart < waitMs) {
      lastObs = await inspectPageState(page, { scanApprovalsTab: true, readActivity: false });
      if (hasPendingApprovals(lastObs.pendingApprovals)) {
        const screenshotPath = await captureScreenshot(page, payload.screenshotsDir, 'stop-needs-approval');
        await task.handOff();
        return {
          ok: true,
          status: STATUSES.NEEDS_APPROVAL,
          spaceId: task.spaceId,
          sidechat: currentSidechat,
          reply: '',
          links: [],
          activity: [],
          approvals: lastObs.pendingApprovals,
          screenshotPath,
          elapsedMs: Date.now() - startedAt,
          reason: '中止过程中出现待审批项，已交接给用户在「批准」面板手动处理。',
        };
      }
      if (!lastObs.isGenerating && isStatusIdle(lastObs.statusText)) {
        const lastAssistant = lastObs.assistantMessages[lastObs.assistantMessages.length - 1];
        const replyText = lastAssistant?.text || '';
        await task.finish({ keep: [] });
        return {
          ok: true,
          status: STATUSES.STOPPED,
          spaceId: null,
          sidechat: currentSidechat,
          reply: replyText,
          links: extractUrls(replyText),
          activity: [],
          approvals: [],
          screenshotPath: null,
          elapsedMs: Date.now() - startedAt,
        };
      }
      await page.waitForTimeout(Math.min(pollIntervalMs, 2000));
    }

    // Could not confirm idle -> hand off truthfully (never fake a cancel!)
    const screenshotPath = await captureScreenshot(page, payload.screenshotsDir, 'stop-still-running');
    const activity = await readRecentActivity(page, 5);
    await task.handOff();
    return {
      ok: true,
      status: STATUSES.RUNNING,
      spaceId: task.spaceId,
      sidechat: currentSidechat,
      reply: lastObs.assistantMessages[lastObs.assistantMessages.length - 1]?.text || '',
      links: [],
      activity,
      approvals: [],
      screenshotPath,
      elapsedMs: Date.now() - startedAt,
      reason: '已发送中止请求，但远程智能体在等待窗口内未确认回到空闲状态，已交接给用户检查。',
    };
  } catch (err) {
    if (created) {
      await safeFinishTask(task);
    }
    return {
      ok: false,
      status: STATUSES.ERROR,
      spaceId: created ? null : task.spaceId,
      sidechat: targetSidechat,
      reply: '',
      links: [],
      activity: [],
      approvals: [],
      screenshotPath: null,
      elapsedMs: Date.now() - startedAt,
      error: err?.message || String(err),
    };
  }
}

async function actionClose(api, payload) {
  const spaces = await api.listTaskSpaces();
  const knownSet = new Set(Array.isArray(payload.knownSpaceIds) ? payload.knownSpaceIds : []);

  let targets = [];
  if (payload.all) {
    targets = spaces.filter(
      (s) =>
        knownSet.has(s.id) ||
        (typeof s.name === 'string' && s.name.startsWith(MUSE_SPACE_PREFIX)),
    );
  } else if (payload.spaceId !== null && payload.spaceId !== undefined) {
    const match = spaces.find((s) => s.id === payload.spaceId);
    if (match) targets = [match];
  }

  const closedSpaceIds = [];
  for (const entry of targets) {
    try {
      let task;
      if (entry.ownership === 'user') {
        task = await api.claimTaskSpace(entry.id);
      } else if (entry.ownership === 'agentDelegatedToUser') {
        task = await api.takeOverTaskSpace(entry.id);
      } else {
        task = await api.taskSpace(entry.id);
      }
      await task.finish({ keep: [] });
      closedSpaceIds.push(entry.id);
    } catch {
      // If space disappeared concurrently, ignore.
    }
  }

  // Brief settle pause because ego-browser tears down finished TaskSpaces asynchronously.
  if (closedSpaceIds.length > 0) {
    await new Promise((resolve) => setTimeout(resolve, 350));
  }

  return {
    ok: true,
    closedSpaceIds,
  };
}

/**
 * Entrypoint invoked by the temporary ESM runner inside `ego-browser nodejs`.
 *
 * @param {string} jobPath
 * @param {string} resultPath
 * @param {object} [overrideApi]
 */
export async function executeEgoJob(jobPath, resultPath, overrideApi) {
  const fsPromises = await import('node:fs/promises');
  const pathMod = await import('node:path');

  let result;
  try {
    const rawJob = await fsPromises.readFile(jobPath, 'utf8');
    const job = JSON.parse(rawJob);
    const api = getEgoApi(overrideApi);
    const payload = job.payload ?? {};

    switch (job.action) {
      case 'doctor':
        result = await actionDoctor(api, payload);
        break;
      case 'sidechats':
        result = await actionSidechats(api, payload);
        break;
      case 'send':
        result = await actionSend(api, payload);
        break;
      case 'poll':
        result = await actionPollOrResume(api, payload, { isResume: false });
        break;
      case 'resume':
        result = await actionPollOrResume(api, payload, { isResume: true });
        break;
      case 'stop':
        result = await actionStop(api, payload);
        break;
      case 'close':
        result = await actionClose(api, payload);
        break;
      default:
        result = {
          ok: false,
          status: STATUSES.ERROR,
          error: `Unknown ego action: ${String(job.action)}`,
        };
    }
  } catch (err) {
    result = {
      ok: false,
      status: STATUSES.ERROR,
      error: err?.message || String(err),
    };
  }

  await fsPromises.mkdir(pathMod.dirname(resultPath), { recursive: true });
  await fsPromises.writeFile(resultPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  return result;
}
