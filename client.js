/**
 * Browser half of @local/dsh-taskboard.
 *
 * Registers a full-height `taskboard` main panel plus a sidebar entry that
 * opens it (the shell calls selectPanel(id) for sidebar.panellist entries).
 * Board data comes from the root-provided session hooks; per-session state
 * comes from the `taskboard` Typert Remote mounted below.
 *
 * UI: four TABS (unread / progress / reply / all) each showing a flat list of
 * sessions.  Each row has a "move to" dropdown to change its state and a status
 * badge.  The unread tab offers "mark as read"; the all tab offers "archive".
 *
 * This is a DSH Client lazy factory: only `react` is a seeded module.
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-taskboard',
  factory(require) {
    console.log('[taskboard] factory executing')
    const React = require('react')
    const h = React.createElement
    const useState = React.useState
    const useEffect = React.useEffect
    const useCallback = React.useCallback
    const useMemo = React.useMemo
    const useRef = React.useRef

    const NS = 'taskboard'
    const PANEL_ID = 'taskboard'
    // Right Sidebar tab identity: the board lives as a session-scoped tab in
    // the right sidebar, opened by the sidebar/header icons while the main area
    // keeps the current conversation.
    const TAB_ID = '@local/dsh-taskboard/sidebar'
    const TAB_KIND = 'taskboardBoard'
    // Custom drag MIME: distinguishes "drag a session row into the composer"
    // (quote insertion) from ordinary text/plain drags used for board reordering.
    const DRAG_MIME = 'application/x-dsh-taskboard-session'

    // Stored per-session state columns (read/done are hidden tabs but remain
    // valid destinations for "move to" and "mark as read").
    const COLUMNS = ['reply', 'progress', 'unread', 'read', 'done']
    // Tabs are editable: their order and labels can be changed in panel-edit
    // mode and are persisted to localStorage. The set of tab KEYS is fixed;
    // only the order and the (optional) label overrides are user-controlled.
    const TAB_DEFS = [
      { key: 'all', ico: '▦' },
      { key: 'progress', ico: '◐' },
      { key: 'reply', ico: '◔' },
      { key: 'unread', ico: '●' },
      { key: 'fav', ico: '☆' },
    ]
    const TAB_KEYS = TAB_DEFS.map(function (d) { return d.key })
    function tabIcon(key) {
      for (var i = 0; i < TAB_DEFS.length; i += 1) if (TAB_DEFS[i].key === key) return TAB_DEFS[i].ico
      return '•'
    }
    function defaultTabs() {
      return TAB_KEYS.map(function (k) { return { key: k, label: '' } })
    }
    function normalizeTabs(arr) {
      var out = []
      if (Array.isArray(arr)) {
        for (var i = 0; i < arr.length; i += 1) {
          var it = arr[i]
          if (!it || typeof it.key !== 'string' || TAB_KEYS.indexOf(it.key) < 0) continue
          if (out.some(function (x) { return x.key === it.key })) continue
          out.push({ key: it.key, label: typeof it.label === 'string' ? it.label.trim() : '' })
        }
      }
      for (var j = 0; j < TAB_KEYS.length; j += 1) {
        if (!out.some(function (x) { return x.key === TAB_KEYS[j] })) out.push({ key: TAB_KEYS[j], label: '' })
      }
      return out
    }
    const TABS_KEY = 'dsh.taskboard.tabs'
    const tabStore = (function () {
      var value = defaultTabs()
      try {
        var raw = window.localStorage.getItem(TABS_KEY)
        if (raw) value = normalizeTabs(JSON.parse(raw))
      } catch (_) {}
      var listeners = new Set()
      return {
        get: function () { return value },
        set: function (v) {
          value = normalizeTabs(v)
          try { window.localStorage.setItem(TABS_KEY, JSON.stringify(value)) } catch (_) {}
          for (var l of Array.from(listeners)) { try { l() } catch (_) {} }
        },
        subscribe: function (fn) {
          listeners.add(fn)
          return function () { listeners.delete(fn) }
        },
      }
    })()
    function tabLabel(tab, t) {
      return tab && tab.label && tab.label.trim() ? tab.label : t(tab ? tab.key : 'all')
    }

    // ---- Shared UI state (v4 prototype) -----------------------------------
    // One boolean mirrors whether the board is open in the right sidebar. Both
    // entry buttons (conversation header + left rail) subscribe to it so their
    // active highlight stays in sync, and either one toggles the same panel.
    function createToggleStore() {
      var value = false
      var listeners = new Set()
      return {
        get: function () { return value },
        set: function (v) {
          if (value === v) return
          value = v
          for (var l of Array.from(listeners)) { try { l() } catch (_) {} }
        },
        subscribe: function (fn) {
          listeners.add(fn)
          return function () { listeners.delete(fn) }
        },
      }
    }
    const boardOpen = createToggleStore()
    // The active tab is shared and persisted: switching sessions remounts the
    // board body, so keeping it in module-level state preserves the selection.
    function createStoredStore(key, initial, validate) {
      var value = initial
      try {
        var raw = window.localStorage.getItem(key)
        if (raw !== null && (!validate || validate(raw))) value = raw
      } catch (_) {}
      var listeners = new Set()
      return {
        get: function () { return value },
        set: function (v) {
          if (value === v) return
          value = v
          try { window.localStorage.setItem(key, v) } catch (_) {}
          for (var l of Array.from(listeners)) { try { l() } catch (_) {} }
        },
        subscribe: function (fn) {
          listeners.add(fn)
          return function () { listeners.delete(fn) }
        },
      }
    }
    const activeTabStore = createStoredStore(
      'dsh.taskboard.activeTab', 'all',
      function (v) { return TAB_KEYS.indexOf(v) >= 0 }
    )
    // v8 dual position: the board lives either in the main panel ('main',
    // default) or as a right-Sidebar tab ('side'). Persisted across restarts.
    const POS_KEY = 'dsh.taskboard.pos'
    const posStore = createStoredStore(POS_KEY, 'main', function (v) { return v === 'main' || v === 'side' })
    function useStoreValue(store) {
      var [v, setV] = useState(store.get())
      useEffect(function () { return store.subscribe(function () { setV(store.get()) }) }, [store])
      return v
    }
    // Pin/drag state is scoped PER TAB: pinning in one tab never affects another.
    // Mirrored to localStorage so it survives a full page refresh / app restart.
    const PREFS_KEY = 'dsh.taskboard.prefs'
    const boardPrefs = (function () {
      var out = {}
      try {
        var raw = window.localStorage.getItem(PREFS_KEY)
        var obj = raw ? JSON.parse(raw) : null
        if (obj && typeof obj === 'object') {
          for (var tab of Object.keys(obj)) {
            var e = obj[tab] || {}
            out[tab] = {
              pinned: new Set(Array.isArray(e.pinned) ? e.pinned : []),
              order: Array.isArray(e.order) ? e.order : [],
            }
          }
        }
      } catch (_) {}
      return out
    })()
    function saveBoardPrefs() {
      try {
        var out = {}
        for (var tab of Object.keys(boardPrefs)) {
          out[tab] = {
            pinned: Array.from(boardPrefs[tab].pinned),
            order: boardPrefs[tab].order,
          }
        }
        window.localStorage.setItem(PREFS_KEY, JSON.stringify(out))
      } catch (_) {}
    }
    function prefsFor(tab) {
      if (!boardPrefs[tab]) boardPrefs[tab] = { pinned: new Set(), order: [] }
      return boardPrefs[tab]
    }
    // Favorites (★) are a property of the SESSION, not of a tab: the same set
    // is visible from every tab and mirrored to localStorage so it survives a
    // full app restart. The dedicated ★ tab lists exactly these sessions.
    const FAV_KEY = 'dsh.taskboard.favorites'
    const favorites = (function () {
      var out = new Set()
      try {
        var raw = window.localStorage.getItem(FAV_KEY)
        var arr = raw ? JSON.parse(raw) : null
        if (Array.isArray(arr)) {
          for (var i = 0; i < arr.length; i += 1) out.add(String(arr[i]))
        }
      } catch (_) {}
      return out
    })()
    function saveFavorites() {
      try { window.localStorage.setItem(FAV_KEY, JSON.stringify(Array.from(favorites))) } catch (_) {}
    }
    function useBoardOpen() {
      var [open, setOpen] = useState(boardOpen.get())
      useEffect(function () { return boardOpen.subscribe(function () { setOpen(boardOpen.get()) }) }, [])
      return open
    }

    const zh = {
      panel: '会话看板',
      shortcutToggle: '切换会话看板',
      shortcutOpenSide: '在右侧栏打开会话看板',
      title: '会话任务看板',
      refresh: '刷新',
      newSession: '新建会话',
      clearSearch: '清除搜索',
      allWorkspaces: '全部工作区',
      search: '搜索会话标题或项目…',
      reply: '待回复',
      progress: '进行中',
      unread: '待阅',
      read: '已读',
      done: '已完成',
      all: '全部会话',
      filterAll: '全部状态',
      sortBy: '排序',
      sortStatus: '按状态',
      sortTime: '按时间',
      running: '运行中',
      approval: '待审批',
      question: '待回答',
      empty: '暂无会话',
      loading: '加载中…',
      error: '操作失败，已回滚',
      noProject: '未命名项目',
      count: '{n} 个会话',
      markRead: '标为已读',
      batchMarkRead: '批量已阅',
      batchArchive: '批量归档',
      selected: '已选 {n} 项',
      archiveError: '归档失败',
      archiveConfirmTitle: '确认归档',
      archiveConfirmBody: '确定要归档选中的 {n} 个会话吗？此操作不可撤销。',
      cancel: '取消',
      confirm: '确认归档',
      archiving: '正在归档会话…',
      archiveDone: '已归档 {n} 个会话',
      pinned: '已置顶',
      pinnedGroup: '📌 已置顶',
      unpin: '取消置顶',
      pin: '置顶',
      dragSort: '拖动排序',
      resetOrder: '重置排序',
      batchPin: '批量置顶',
      batchUnpin: '批量取消置顶',
      movedToast: '已调整顺序：{n}',
      movedInToast: '已置顶并排序：{n}',
      movedOutToast: '已取消置顶并排序：{n}',
      pinnedToast: '已置顶：{n}',
      unpinnedToast: '已取消置顶：{n}',
      batchPinnedToast: '已批量置顶 {n} 项',
      batchUnpinnedToast: '已批量取消置顶 {n} 项',
      undo: '撤销',
      undone: '已撤销',
      quoteLabel: '会话引用',
      quoteDetail: '来自会话看板',
      project: '项目',
      time: '时间',
      filterMore: '筛选',
      more: '更多',
      selectAll: '全选',
      batchStop: '批量停止',
      stopConfirmTitle: '确认批量停止',
      stopConfirmBody: '确定要停止选中的 {n} 个会话吗？将取消它们正在运行的回合，此操作不可撤销。',
      stopConfirmBtn: '确认停止',
      stopping: '正在停止会话…',
      stopDone: '已停止 {n} 个会话',
      pinOperation: '置顶操作',
      pinOpTitle: '选择置顶操作',
      pinOpBody: '所选会话同时包含已置顶和未置顶的项，请选择要执行的操作。',
      edit: '编辑',
      editSession: '编辑会话',
      editTitle: '标题',
      editStatus: '状态',
      save: '保存',
      editDone: '已保存会话信息',
      editNeedSingle: '编辑需选中且仅选中 1 个会话',
      fav: '★ 收藏',
      favorite: '收藏',
      unfavorite: '取消收藏',
      favToast: '已收藏：{n}',
      unfavToast: '已取消收藏：{n}',
      batchUnfav: '取消收藏',
      unfavConfirmTitle: '确认取消收藏',
      unfavConfirmBody: '确定要取消收藏选中的 {n} 个会话吗？',
      unfavConfirmBtn: '确认取消收藏',
      unfavRunning: '正在取消收藏…',
      unfavProgress: '已处理 {done} / {total}',
      unfavDone: '已取消收藏 {n} 个会话',
      favEmptyHint: '在任意会话行点击 ☆ 即可收藏，收藏后会出现在这里',
      panelEdit: '面板编辑',
      panelEditHint: '面板编辑模式',
      panelEditHelp: '拖拽标签左侧手柄可调整顺序，双击标签名或点 ✎ 可改名',
      moveToSide: '移到侧栏',
      moveToMain: '移到主面板',
      movePosition: '显示位置',
      enterSave: '回车保存',
      editTab: '编辑标签',
      renameTab: '双击改名',
      tabDrag: '拖动排序',
      tabHoverTitle: '双击改名',
    }
    const en = {
      panel: 'Board',
      shortcutToggle: 'Toggle session board',
      shortcutOpenSide: 'Open session board in right sidebar',
      title: 'Session taskboard',
      refresh: 'Refresh',
      newSession: 'New session',
      clearSearch: 'Clear search',
      allWorkspaces: 'All workspaces',
      search: 'Search session title or project…',
      reply: 'Needs reply',
      progress: 'In progress',
      unread: 'Unread',
      read: 'Read',
      done: 'Done',
      all: 'All sessions',
      filterAll: 'All statuses',
      sortBy: 'Sort',
      sortStatus: 'By status',
      sortTime: 'By time',
      running: 'Running',
      approval: 'Approval needed',
      question: 'Question',
      empty: 'No sessions',
      loading: 'Loading…',
      error: 'Update failed, reverted',
      noProject: 'Untitled project',
      count: '{n} sessions',
      markRead: 'Mark as read',
      batchMarkRead: 'Mark all read',
      batchArchive: 'Archive',
      selected: '{n} selected',
      archiveError: 'Archive failed',
      archiveConfirmTitle: 'Confirm archive',
      archiveConfirmBody: 'Archive the {n} selected session(s)? This cannot be undone.',
      cancel: 'Cancel',
      confirm: 'Archive',
      archiving: 'Archiving sessions…',
      archiveDone: 'Archived {n} session(s)',
      pinned: 'Pinned',
      pinnedGroup: '📌 Pinned',
      unpin: 'Unpin',
      pin: 'Pin',
      dragSort: 'Drag to reorder',
      resetOrder: 'Reset order',
      batchPin: 'Pin selected',
      batchUnpin: 'Unpin selected',
      movedToast: 'Reordered: {n}',
      movedInToast: 'Pinned and reordered: {n}',
      movedOutToast: 'Unpinned and reordered: {n}',
      pinnedToast: 'Pinned: {n}',
      unpinnedToast: 'Unpinned: {n}',
      batchPinnedToast: 'Pinned {n} sessions',
      batchUnpinnedToast: 'Unpinned {n} sessions',
      undo: 'Undo',
      undone: 'Undone',
      quoteLabel: 'Session quote',
      quoteDetail: 'From session board',
      project: 'Project',
      time: 'Time',
      filterMore: 'Filter',
      more: 'More',
      selectAll: 'Select all',
      batchStop: 'Stop selected',
      stopConfirmTitle: 'Confirm stop',
      stopConfirmBody: 'Stop the {n} selected session(s)? Their running turns will be cancelled. This cannot be undone.',
      stopConfirmBtn: 'Stop selected',
      stopping: 'Stopping sessions…',
      stopDone: 'Stopped {n} session(s)',
      pinOperation: 'Pin operation',
      pinOpTitle: 'Choose pin action',
      pinOpBody: 'The selection contains both pinned and unpinned sessions. Choose the action to apply.',
      edit: 'Edit',
      editSession: 'Edit session',
      editTitle: 'Title',
      editStatus: 'Status',
      save: 'Save',
      editDone: 'Session details saved',
      editNeedSingle: 'Select exactly one session to edit',
      fav: '★ Favorites',
      favorite: 'Favorite',
      unfavorite: 'Unfavorite',
      favToast: 'Favorited: {n}',
      unfavToast: 'Unfavorited: {n}',
      batchUnfav: 'Unfavorite',
      unfavConfirmTitle: 'Confirm unfavorite',
      unfavConfirmBody: 'Unfavorite the {n} selected session(s)?',
      unfavConfirmBtn: 'Confirm unfavorite',
      unfavRunning: 'Unfavoriting…',
      unfavProgress: 'Processed {done} / {total}',
      unfavDone: 'Unfavorited {n} session(s)',
      favEmptyHint: 'Click ☆ on any session row to favorite it; favorites appear here',
      panelEdit: 'Panel edit',
      panelEditHint: 'Panel edit mode',
      panelEditHelp: 'Drag the handle on a tab to reorder; double-click a name or click ✎ to rename',
      moveToSide: 'Move to sidebar',
      moveToMain: 'Move to main panel',
      movePosition: 'Display position',
      enterSave: 'Enter to save',
      editTab: 'Edit tab',
      renameTab: 'Double-click to rename',
      tabDrag: 'Drag to reorder',
      tabHoverTitle: 'Double-click to rename',
    }

    // Per-session title overrides made through the edit dialog. Kept in module
    // scope so they survive a tab close/reopen or refresh, like pin/order prefs,
    // and mirrored to localStorage so they survive a full app restart.
    const TITLE_KEY = 'dsh.taskboard.titleOverrides'
    const titleOverrides = (function () {
      try {
        var raw = window.localStorage.getItem(TITLE_KEY)
        var obj = raw ? JSON.parse(raw) : null
        return obj && typeof obj === 'object' ? obj : {}
      } catch (_) { return {} }
    })()
    function saveTitleOverride(id, title) {
      titleOverrides[id] = title
      try { window.localStorage.setItem(TITLE_KEY, JSON.stringify(titleOverrides)) } catch (_) {}
    }

    function createTaskboardContribution() {
      const codec = (type, schema) => ({
        mode: 'strict',
        typeSymbol: type,
        create() {
          return {
            nonoptional() { return this },
            optional() { return this },
            parse(value) { return value },
          }
        },
        jsonSchema: schema,
      })
      const objectCodec = codec('object', { type: 'object' })
      const result = { mode: 'src-json' }
      const direct = { kind: 'direct' }
      const pkg = '@local/dsh-taskboard'
      const param = (name, valueCodec) => ({
        name,
        wire: name,
        source: 'json',
        codec: valueCodec,
        strictCodec: valueCodec,
      })
      return {
        package: pkg,
        descriptors: [
          { id: `${pkg}#taskboard/list`, service: 'taskboard', namespace: 'taskboard', method: 'list', invocation: direct, parameters: [], result },
          { id: `${pkg}#taskboard/setState`, service: 'taskboard', namespace: 'taskboard', method: 'setState', invocation: direct, parameters: [param('input', objectCodec)], result },
          { id: `${pkg}#taskboard/clear`, service: 'taskboard', namespace: 'taskboard', method: 'clear', invocation: direct, parameters: [param('input', objectCodec)], result },
          { id: `${pkg}#taskboard/changes`, service: 'taskboard', namespace: 'taskboard', method: 'changes', mode: 'stream', invocation: direct, parameters: [], cancellation: { parameter: 'signal' }, result },
        ],
      }
    }

    async function callRemote(ctx, method, ...args) {
      // The `remote.taskboard` namespace is provided by a sibling fiber that our
      // own $mount() creates during apply().  Dot access (`ctx.remote.taskboard`)
      // climbs the *ancestor* fiber chain and can never see that sibling, so read
      // it straight from the service store with ctx.get(...).  The namespace only
      // becomes ACTIVE after the async $mount resolves, so poll briefly.
      var ns = null
      if (ctx.get && typeof ctx.get === 'function') {
        try { ns = ctx.get('remote.taskboard') } catch (e) { ns = null }
      }
      if (!ns && ctx.remote) {
        try { ns = ctx.remote.taskboard } catch (e) { ns = null }
      }
      if (!ns || typeof ns[method] !== 'function') {
        throw new Error(`taskboard remote method ${method} is not mounted`)
      }
      const res = await ns[method](...args)
      if (res && typeof res === 'object' && 'ok' in res) {
        if (!res.ok) {
          const msg = res.error && res.error.message ? res.error.message : String(res.error)
          throw new Error(msg)
        }
        return res.value
      }
      return res
    }

    function basename(cwd) {
      if (typeof cwd !== 'string' || cwd.length === 0) return ''
      const parts = cwd.replace(/[\\/]+$/, '').split(/[\\/]/)
      return parts[parts.length - 1] || ''
    }

    function fmtText(tpl, key, value) {
      return typeof tpl === 'string' ? tpl.replace('{' + key + '}', String(value)) : String(value)
    }

    function fmtTime(ts) {
      if (typeof ts !== 'number') return ''
      try {
        return new Date(ts).toLocaleString()
      } catch {
        return ''
      }
    }

    // Theme-following foreground tokens + soft backgrounds for status chips.
    // Each status gets a DISTINCT color family so they never look identical.
    const COLORS = {
      unread: { fg: 'var(--dsw-alias-brand-primary, #3370ff)', bg: 'rgba(51,112,255,0.14)' },
      progress: { fg: 'var(--dsw-alias-state-success-primary, #2f9e44)', bg: 'rgba(47,158,68,0.14)' },
      reply: { fg: 'var(--dsw-alias-state-warn-primary, #e8890c)', bg: 'rgba(232,137,12,0.15)' },
      question: { fg: 'var(--dsw-alias-brand-primary, #3370ff)', bg: 'rgba(51,112,255,0.13)' },
      read: { fg: 'var(--dsw-alias-label-secondary, #4b5563)', bg: 'rgba(156,163,175,0.12)' },
      done: { fg: '#8b5cf6', bg: 'rgba(139,92,246,0.14)' },
    }

    const S = {
      root: { display: 'flex', flexDirection: 'column', height: '100%', width: '100%', minWidth: 0, overflow: 'hidden', color: 'var(--dsw-alias-label-primary)', fontSize: '13px', position: 'relative' },
      topbar: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px 10px', gap: '12px', flexShrink: 0 },
      titleBox: { display: 'flex', flexDirection: 'column', gap: '2px' },
      title: { fontSize: '18px', fontWeight: 600 },
      subtitle: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' },
      actions: { display: 'flex', gap: '8px' },
      btn: {
        padding: '6px 12px', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '6px',
        background: 'transparent', color: 'var(--dsw-alias-label-primary)', cursor: 'pointer', fontSize: '12px',
        whiteSpace: 'nowrap', flexShrink: 0,
      },
      btnPrimary: {
        padding: '6px 12px', border: '1px solid var(--dsw-alias-brand-primary, #3370ff)', borderRadius: '6px',
        background: 'var(--dsw-alias-brand-primary, #3370ff)', color: '#fff', cursor: 'pointer', fontSize: '12px',
        whiteSpace: 'nowrap', flexShrink: 0,
      },
      // Disabled buttons are simply greyed out; no hover/pointer change.
      btnDisabled: { opacity: 0.4, cursor: 'default' },
      // Warning-toned batch button (batch stop).
      btnWarn: {
        padding: '6px 12px', border: '1px solid var(--dsw-alias-warning, #f5a623)', borderRadius: '6px',
        background: 'var(--dsw-alias-warning-soft, rgba(245,166,35,.12))', color: 'var(--dsw-alias-warning, #f5a623)',
        cursor: 'pointer', fontSize: '12px', fontWeight: 600,
      },
      // Three-state select-all checkbox in the batch bar.
      selAll: { display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer', userSelect: 'none',
        fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', whiteSpace: 'nowrap' },
      selAllBox: { width: '16px', height: '16px', cursor: 'pointer', accentColor: 'var(--dsw-alias-brand-primary, #3370ff)' },
      stopBarFill: { height: '100%', background: 'var(--dsw-alias-warning, #f5a623)', transition: 'width .2s ease' },
      favBarFill: { height: '100%', background: 'var(--dsw-alias-state-warn-primary, #e8890c)', transition: 'width .2s ease' },
      refreshIco: { display: 'inline-block', transition: 'transform .5s ease', transform: 'none' },
      filterbar: { display: 'flex', alignItems: 'center', gap: '10px', padding: '0 20px 12px', flexShrink: 0 },
      select: {
        padding: '6px 8px', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '6px',
        background: 'transparent', color: 'var(--dsw-alias-label-primary)', fontSize: '12px', maxWidth: '220px',
      },
      selectBase: {
        display: 'inline-flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px',
        fontFamily: 'inherit', cursor: 'pointer', textAlign: 'left', appearance: 'none',
      },
      caret: { fontSize: '9px', opacity: 0.55, flexShrink: 0 },
      option: {
        padding: '6px 10px', borderRadius: '4px', cursor: 'pointer',
        color: 'var(--dsw-alias-label-primary)',
      },
      optionActive: {
        background: 'var(--dsw-alias-interactive-bg-hover, rgba(51,112,255,0.12))',
        color: 'var(--dsw-alias-brand-primary, #3370ff)', fontWeight: 600,
      },
      optionHover: {
        background: 'var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,0.06))',
      },
      menu: {
        position: 'absolute', top: 'calc(100% + 4px)', left: 0, zIndex: 1000,
        minWidth: '100%', padding: '4px', borderRadius: '6px',
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-overlay, var(--dsw-menu-surface-fill, var(--dsw-alias-bg-layer-1, #fff)))',
        boxShadow: 'var(--dsw-shadow-lv3, 0 8px 24px rgba(0,0,0,0.2))',
        maxHeight: '240px', overflowY: 'auto', fontFamily: 'inherit', fontSize: '12px',
      },
      input: {
        padding: '6px 10px', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '6px',
        background: 'transparent', color: 'var(--dsw-alias-label-primary)', fontSize: '12px', flex: 1, minWidth: '120px',
      },
      // Search field + inline clear button. The wrapper owns the flex slot so
      // the clear button can sit inside the field's right edge.
      searchWrap: { position: 'relative', display: 'flex', alignItems: 'center', flex: 1, minWidth: '120px' },
      searchClear: {
        position: 'absolute', right: '6px', top: '50%', transform: 'translateY(-50%)',
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        width: '16px', height: '16px', padding: 0, borderRadius: '50%',
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-base, #fff))',
        color: 'var(--dsw-alias-label-secondary)', fontSize: '11px', lineHeight: 1, cursor: 'pointer',
      },
      tabs: {
        display: 'flex', gap: '2px', padding: '0 20px', borderBottom: '1px solid var(--dsw-alias-border-l1)',
        flexShrink: 0, overflowX: 'auto',
      },
      tab: {
        padding: '11px 14px 10px', border: 'none', background: 'transparent', cursor: 'pointer', fontSize: '13px',
        // Declare borderBottomColor explicitly: the active style overrides it,
        // and on switching back a style-diff that clears the inline
        // border-bottom-color would otherwise fall back to currentColor (dark).
        borderBottom: '2px solid transparent', borderBottomColor: 'transparent', display: 'inline-flex', alignItems: 'center', gap: '7px', whiteSpace: 'nowrap',
        color: 'var(--dsw-alias-label-secondary)',
      },
      tabActive: {
        color: 'var(--dsw-alias-brand-primary, #3370ff)', fontWeight: 600,
        borderBottomColor: 'var(--dsw-alias-brand-primary, #3370ff)',
      },
      tabCount: {
        minWidth: '20px', padding: '0 6px', height: '18px', lineHeight: '18px', borderRadius: '9px',
        background: 'var(--dsw-alias-bg-layer-2, rgba(0,0,0,0.06))', color: 'var(--dsw-alias-label-tertiary)',
        fontSize: '11px', textAlign: 'center', fontWeight: 500, display: 'inline-block',
      },
      tabCountActive: {
        background: 'var(--dsw-alias-brand-primary, #3370ff)', color: '#fff', fontWeight: 600,
      },
      listHead: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', padding: '12px 20px 8px', flexShrink: 0, minHeight: '36px' },
      selGroup: { display: 'flex', alignItems: 'center', gap: '10px', flexShrink: 0 },
      btnGroup: { display: 'flex', alignItems: 'center', gap: '8px', justifyContent: 'flex-end', minWidth: 0 },
      hint: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' },
      batchBox: { display: 'flex', alignItems: 'center', gap: '10px' },
      selCount: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' },
      list: { flex: 1, overflowY: 'auto', padding: '4px 20px 20px' },
      row: {
        display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 12px',
        border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '8px', marginBottom: '8px', cursor: 'pointer',
        position: 'relative', transition: 'background .16s ease, border-color .16s ease, box-shadow .16s ease, transform .16s ease',
      },
      rowHoverBar: {
        position: 'absolute', left: 0, top: 0, bottom: 0, width: '3px',
        borderTopLeftRadius: '8px', borderBottomLeftRadius: '8px',
        background: 'var(--dsw-alias-brand-primary, #3370ff)',
        opacity: 0, transition: 'opacity .16s ease', pointerEvents: 'none',
      },
      rowSelected: {
        borderColor: 'var(--dsw-alias-brand-primary, #3370ff)',
        background: 'rgba(51,112,255,0.06)',
      },
      // Explicit unselected values. React clears removed style keys to '';
      // because S.row sets `border` as a shorthand, clearing `borderColor`
      // falls back to currentColor (black) instead of the shorthand's color.
      // Providing both states keeps the border/background stable on uncheck.
      rowSelectedOff: {
        borderColor: 'var(--dsw-alias-border-l1)',
        background: 'transparent',
      },
      ck: { width: '16px', height: '16px', flexShrink: 0, cursor: 'pointer' },
      rowMain: { flex: 1, minWidth: 0 },
      rowTitle: { fontSize: '13px', fontWeight: 500, wordBreak: 'break-word', marginBottom: '3px' },
      rowMeta: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)', flexWrap: 'wrap' },
      avatar: {
        width: '28px', height: '28px', borderRadius: '50%', display: 'inline-flex', alignItems: 'center',
        justifyContent: 'center', border: '1px solid var(--dsw-alias-border-l1)', fontSize: '12px', flexShrink: 0,
        fontWeight: 600, color: 'var(--dsw-alias-label-secondary)',
      },
      rowRight: { display: 'flex', alignItems: 'center', gap: '10px', flexShrink: 0 },
      state: {
        display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '3px 9px', borderRadius: '999px',
        fontSize: '11px', whiteSpace: 'nowrap', fontWeight: 500, lineHeight: 1, border: '1px solid transparent',
      },
      stateDot: { width: '6px', height: '6px', borderRadius: '50%', flexShrink: 0 },
      empty: { padding: '24px 10px', textAlign: 'center', color: 'var(--dsw-alias-label-tertiary)', fontSize: '12px' },
      overlay: { position: 'absolute', bottom: '20px', left: '50%', transform: 'translateX(-50%)', padding: '8px 16px', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '8px', fontSize: '12px', background: 'var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-base, #fff))' },
      // Batch-archive confirmation dialog + progress, centered in the panel.
      dialogMask: {
        position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
        background: 'rgba(0,0,0,0.32)', zIndex: 50, padding: '20px',
      },
      dialog: {
        width: '100%', maxWidth: '320px', padding: '20px', borderRadius: '10px',
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-base, #fff))',
        boxShadow: 'var(--dsw-shadow-lv3, 0 12px 32px rgba(0,0,0,.28))',
      },
      dialogTitle: { fontSize: '14px', fontWeight: 600, marginBottom: '10px' },
      dialogBody: { fontSize: '12px', lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary)', marginBottom: '18px' },
      dialogBtns: { display: 'flex', justifyContent: 'flex-end', gap: '8px' },
      archiveProgress: { marginTop: '14px' },
      archiveBarTrack: {
        height: '6px', borderRadius: '3px', overflow: 'hidden',
        background: 'var(--dsw-alias-bg-layer-2, rgba(0,0,0,.06))',
      },
      archiveBarFill: {
        height: '100%', background: 'var(--dsw-alias-brand-primary, #3370ff)',
        transition: 'width .2s ease',
      },
      archiveProgressText: { marginTop: '8px', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' },
      // v4: full-panel refresh effect, pin + drag ordering.
      body: { display: 'flex', flexDirection: 'column', flex: '1', minHeight: 0 },
      progressWrap: { position: 'relative', height: '2px', flexShrink: 0, overflow: 'hidden', background: 'transparent' },
      progressBar: { display: 'block', width: '28%', height: '100%', background: 'var(--dsw-alias-brand-primary, #3370ff)' },
      progressGlow: {
        position: 'absolute', top: 0, left: 0, right: 0, height: '64px', pointerEvents: 'none',
        background: 'linear-gradient(180deg, var(--dsw-alias-brand-primary, #3370ff) 0%, transparent 100%)',
        opacity: 0, transition: 'opacity .2s ease', zIndex: 5,
      },
      rowTools: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '3px', flexShrink: 0 },
      dragHandle: {
        cursor: 'grab', color: 'var(--dsw-alias-label-tertiary)', fontSize: '11px',
        userSelect: 'none', padding: '0 2px', lineHeight: 1,
      },
      pinBtn: {
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        width: '22px', height: '22px', padding: 0, border: 'none', borderRadius: '5px',
        background: 'transparent', color: 'var(--dsw-alias-label-tertiary)', cursor: 'pointer',
      },
      pinBtnOn: {
        color: 'var(--dsw-alias-brand-primary, #3370ff)',
        background: 'var(--dsw-alias-interactive-bg-hover, rgba(51,112,255,.12))',
      },
      favBtn: {
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        width: '22px', height: '22px', padding: 0, border: 'none', borderRadius: '5px',
        background: 'transparent', color: 'var(--dsw-alias-label-tertiary)', cursor: 'pointer',
      },
      favBtnOn: {
        color: 'var(--dsw-alias-state-warn-primary, #e8890c)',
        background: 'rgba(232,137,12,.12)',
      },
      rowEnd: { display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0, marginLeft: 'auto' },
      rowPinned: { borderLeft: '3px solid var(--dsw-alias-brand-primary, #3370ff)' },
      rowDragging: { opacity: 0.35 },
      pinLabel: { display: 'inline-flex', alignItems: 'center', gap: '5px', color: 'var(--dsw-alias-brand-primary, #3370ff)', fontSize: '10px', marginLeft: '6px', fontWeight: 600 },
      pinOrder: {
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        minWidth: '15px', height: '15px', padding: '0 3px', borderRadius: '8px',
        background: 'var(--dsw-alias-brand-primary, #3370ff)', color: '#fff', fontSize: '9px', fontWeight: 700,
      },
      groupHead: {
        display: 'flex', alignItems: 'center', gap: '6px', padding: '10px 2px 4px',
        fontSize: '11px', fontWeight: 600, color: 'var(--dsw-alias-label-tertiary)',
      },
      groupHeadPinned: { color: 'var(--dsw-alias-brand-primary, #3370ff)' },
      // Blank drop strip replacing the pinned group label. Pinned rows already
      // carry a pin badge + order number, so the icon/"已置顶"/count header is
      // redundant; this keeps the drop-above-first-pinned-row target alive.
      groupDropStrip: { height: '6px', flexShrink: 0 },
      groupDropActive: {
        background: 'var(--dsw-alias-interactive-bg-hover, rgba(51,112,255,.08))',
        borderRadius: '6px',
      },
      dropGap: {
        height: '2px', margin: '3px 2px', borderRadius: '2px',
        background: 'var(--dsw-alias-brand-primary, #3370ff)',
      },
      dropBefore: { boxShadow: '0 -2px 0 var(--dsw-alias-brand-primary, #3370ff)' },
      dropAfter: { boxShadow: '0 2px 0 var(--dsw-alias-brand-primary, #3370ff)' },
      toastUndo: {
        marginLeft: '14px', padding: 0, border: 'none', background: 'transparent',
        color: 'var(--dsw-alias-brand-primary, #3370ff)', cursor: 'pointer',
        fontSize: '12px', fontWeight: 600,
      },
      // Edit dialog: title input + status radio group.
      dialogLabel: { display: 'block', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', margin: '12px 0 6px' },
      dialogInput: {
        width: '100%', padding: '7px 10px', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '6px',
        background: 'transparent', color: 'var(--dsw-alias-label-primary)', fontSize: '12px', fontFamily: 'inherit',
      },
      dialogRadios: { display: 'flex', flexWrap: 'wrap', gap: '6px 14px' },
      dialogRadio: { display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '12px', color: 'var(--dsw-alias-label-primary)', cursor: 'pointer' },
    }

    // Keyframes for the whole-panel refresh sweep and body fade. Rendered as a
    // <style> inside the board so no external CSS file / theme coupling is needed.
    const V4_CSS = [
      '@keyframes tb-sweep { from { transform: translateX(-110%); } to { transform: translateX(380%); } }',
      '@keyframes tb-body-in { from { opacity: 0.25; transform: translateY(5px); } to { opacity: 1; transform: none; } }',
      '.tb-refreshing .tb-progress i { animation: tb-sweep .75s linear infinite; }',
      '.tb-refreshing .tb-progress-glow { opacity: 0.5 !important; }',
      '.tb-refreshing .tb-body { animation: tb-body-in .6s ease; }',
    ].join('\n')

    // Narrow-panel adaptation. The board measures its own width (ResizeObserver
    // below) and tags the root with tb-density-*. CSS then progressively hides
    // secondary details so nothing overflows; hidden controls move into the
    // "筛选" / "⋯" popovers instead of disappearing.
    const RESPONSIVE_CSS = [
      '.tb-filterbar { position: relative; }',
      '.tb-root.tb-density-compact .tb-avatar, .tb-root.tb-density-tiny .tb-avatar { display: none !important; }',
      '.tb-root.tb-density-tiny .tb-drag { display: none !important; }',
      '.tb-root.tb-density-tiny .tb-meta { display: none !important; }',
      '.tb-root.tb-density-compact .tb-time { display: none !important; }',
      '.tb-root.tb-density-compact .tb-title, .tb-root.tb-density-tiny .tb-title { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.tb-root.tb-density-tiny .tb-tabnum { display: none !important; }',
      '.tb-root.tb-density-tiny .tb-state-label { display: none !important; }',
      '.tb-root.tb-density-tiny .tb-statechip { padding: 3px 6px; }',
      '.tb-root.tb-density-tiny .tb-search { min-width: 0; }',
      '.tb-filtermore { display: none !important; }',
      '.tb-root.tb-density-compact .tb-filtermore, .tb-root.tb-density-tiny .tb-filtermore { display: inline-flex !important; }',
      '.tb-filtercontrols { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }',
      '.tb-root.tb-density-compact .tb-filtercontrols, .tb-root.tb-density-tiny .tb-filtercontrols { display: none; position: absolute; top: calc(100% + 4px); left: 0; right: 0; z-index: 50; padding: 10px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-overlay, var(--dsw-menu-surface-fill, var(--dsw-alias-bg-layer-1, #fff))); box-shadow: var(--dsw-shadow-lv3, 0 8px 24px rgba(0,0,0,.2)); }',
      '.tb-root.tb-density-compact .tb-filtercontrols.tb-open, .tb-root.tb-density-tiny .tb-filtercontrols.tb-open { display: flex; flex-direction: column; align-items: stretch; white-space: nowrap; }',
      '.tb-root.tb-density-compact .tb-filtercontrols.tb-open > *, .tb-root.tb-density-tiny .tb-filtercontrols.tb-open > * { width: 100%; }',
      '.tb-morewrap { display: block; position: relative; }',
      '.tb-morepop { display: none; position: absolute; right: 0; top: calc(100% + 4px); z-index: 60; flex-direction: column; gap: 4px; padding: 6px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1, #fff)); box-shadow: var(--dsw-shadow-lv3, 0 8px 24px rgba(0,0,0,.2)); }',
      '.tb-morepop.tb-open { display: flex; }',
      // Top-bar buttons (refresh / new session) collapse into a "..." popover
      // when the panel gets narrow, mirroring the filter/more popovers.
      '.tb-topactions { display: flex; align-items: center; gap: 8px; }',
      '.tb-topmore { display: none; position: relative; }',
      '.tb-root.tb-density-compact .tb-topaction, .tb-root.tb-density-tiny .tb-topaction { display: none !important; }',
      '.tb-root.tb-density-compact .tb-topmore, .tb-root.tb-density-tiny .tb-topmore { display: block; }',
      '.tb-toppop { display: none; position: absolute; right: 0; top: calc(100% + 4px); z-index: 60; flex-direction: column; gap: 4px; padding: 6px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1, #fff)); box-shadow: var(--dsw-shadow-lv3, 0 8px 24px rgba(0,0,0,.2)); }',
      '.tb-toppop.tb-open { display: flex; }',
      '.tb-toppop button, .tb-morepop button { white-space: nowrap; width: 100%; }',
      '.tb-disabled { pointer-events: none; }',
      '.tb-root.tb-density-compact .tb-title, .tb-root.tb-density-tiny .tb-title { font-size: 15px; }',
      // Row hover feedback: highlight the whole row, reveal the left brand bar,
      // make the drag handle clearer. Focus gets the same treatment for keyboard.
      '.tb-row:hover, .tb-row.tb-focused { background: var(--dsw-alias-interactive-bg-hover, rgba(51,112,255,.08)) !important; border-color: var(--dsw-alias-brand-primary, #3370ff) !important; box-shadow: var(--dsw-shadow-lv3, 0 3px 12px rgba(0,0,0,.12)); transform: translateY(-1px); }',
      '.tb-row:hover .tb-hoverbar, .tb-row.tb-focused .tb-hoverbar { opacity: 1 !important; }',
      '.tb-row:hover .tb-drag, .tb-row.tb-focused .tb-drag { opacity: 1 !important; }',
      '.tb-drag { opacity: .5; transition: opacity .16s ease; }',
    ].join('\n')

    // v7/v8 additions: live stat cards, panel-edit mode bar, and editable tabs.
    const V78_CSS = [
      // Stats strip: one clickable card per non-"all" tab, in tab order.
      '.tb-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(132px, 1fr)); gap: 10px; padding: 0 20px 14px; flex-shrink: 0; }',
      '.tb-root.tb-density-tiny .tb-stats { display: none !important; }',
      '.tb-stat { display: flex; align-items: center; gap: 10px; padding: 14px 16px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: transparent; color: var(--dsw-alias-label-primary); cursor: pointer; text-align: left; font-family: inherit; min-width: 0; }',
      '.tb-stat:hover { border-color: var(--dsw-alias-brand-primary, #3370ff); background: var(--dsw-alias-interactive-bg-hover, rgba(51,112,255,.08)); }',
      '.tb-stat.tb-on { border-color: var(--dsw-alias-brand-primary, #3370ff); background: rgba(51,112,255,.08); }',
      '.tb-stat .tb-n { font-size: 26px; font-weight: 700; line-height: 1.05; }',
      '.tb-stat .tb-l { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--dsw-alias-label-tertiary); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.tb-stat .tb-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; display: inline-block; }',
      // Panel edit hint bar.
      '.tb-editbar { display: flex; align-items: center; gap: 7px; padding: 7px 20px; font-size: 11px; color: var(--dsw-alias-brand-primary, #3370ff); background: rgba(51,112,255,.08); border-bottom: 1px solid rgba(51,112,255,.22); flex-shrink: 0; }',
      '.tb-editbar .tb-pulse { width: 7px; height: 7px; border-radius: 50%; background: var(--dsw-alias-brand-primary, #3370ff); animation: tb-pulse 1.4s infinite; }',
      '@keyframes tb-pulse { 0%,100% { opacity: 1 } 50% { opacity: .35 } }',
      '.tb-editbar b { font-weight: 650; }',
      // Tabs in edit mode: dashed outlines, always-visible handles.
      '.tb-root .tb-tabs.tb-editmode { background: rgba(51,112,255,.03); border-bottom-color: rgba(51,112,255,.22); }',
      '.tb-root .tb-tabs.tb-editmode .tb-tab { border: 1px dashed transparent !important; border-bottom-width: 2px !important; border-bottom-style: solid !important; border-radius: 8px !important; margin: 4px 0 !important; padding: 6px 8px !important; background: transparent !important; }',
      '.tb-root .tb-tabs.tb-editmode .tb-tab:hover { border-color: var(--dsw-alias-brand-primary, #3370ff) !important; background: rgba(51,112,255,.08) !important; }',
      '.tb-root .tb-tabs.tb-editmode .tb-tab.tb-tab-on { border-color: var(--dsw-alias-brand-primary, #3370ff) !important; }',
      '.tb-root .tb-tabs.tb-editmode .tb-tab .tb-tabgrip { opacity: 1 !important; }',
      '.tb-tabgrip { display: inline-flex; align-items: center; cursor: grab; color: var(--dsw-alias-label-tertiary); opacity: .55; flex: none; }',
      '.tb-tabgrip:hover { color: var(--dsw-alias-brand-primary, #3370ff); opacity: 1; }',
      '.tb-tab.tb-tabdragging { opacity: .35; }',
      '.tb-tab.tb-dropbefore { box-shadow: inset 3px 0 0 var(--dsw-alias-brand-primary, #3370ff); }',
      '.tb-tab.tb-dropafter { box-shadow: inset -3px 0 0 var(--dsw-alias-brand-primary, #3370ff); }',
      '.tb-tab .tb-tico { font-size: 12px; line-height: 1; opacity: .85; }',
      '.tb-tab .tb-tname { max-width: 120px; overflow: hidden; text-overflow: ellipsis; }',
      '.tb-tabedit { border: 1px solid var(--dsw-alias-brand-primary, #3370ff); border-radius: 6px; font-size: 12px; padding: 2px 6px; outline: none; width: 92px; font-family: inherit; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-base, #fff)); box-shadow: 0 0 0 3px rgba(51,112,255,.12); }',
      '.tb-tab .tb-edit-hint { font-size: 9.5px; color: var(--dsw-alias-brand-primary, #3370ff); font-weight: 500; white-space: nowrap; }',
      '.tb-tab .tb-tbtn { border: 0; background: transparent; color: var(--dsw-alias-label-tertiary); cursor: pointer; font-size: 11px; line-height: 1; padding: 2px; border-radius: 5px; opacity: 0; transition: .15s; display: inline-flex; align-items: center; justify-content: center; }',
      '.tb-tab:hover .tb-tbtn, .tb-tab.tb-tab-on .tb-tbtn { opacity: 1; }',
      '.tb-tab .tb-tbtn:hover { background: rgba(51,112,255,.16); color: var(--dsw-alias-brand-primary, #3370ff); }',
    ].join('\n')

    function BoardIcon() {
      return h('svg', { viewBox: '0 0 24 24', width: '18', height: '18', fill: 'none', stroke: 'currentColor', strokeWidth: '1.8', 'aria-hidden': true },
        h('rect', { x: '3', y: '4', width: '5', height: '16', rx: '1' }),
        h('rect', { x: '10', y: '4', width: '5', height: '11', rx: '1' }),
        h('rect', { x: '17', y: '4', width: '4', height: '14', rx: '1' }),
      )
    }

    // Left-sidebar entry that lives in the panel list alongside Plugins,
    // Automation tasks and Session sync (below Session sync). DSH renders the
    // icon returned by `sidebar.panellist` for us and handles the row click via
    // `layout.selectPanel(PANEL_ID)`, which mounts the `main` panel below. Its
    // highlight follows the same open-state store as the header icon, so the
    // two entry points stay in sync.
    function BoardPanelIcon(props) {
      var open = useBoardOpen()
      var size = (props && props.size) || 18
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: open ? 'var(--dsw-alias-brand-primary, #3370ff)' : 'currentColor',
        strokeWidth: '1.8', 'aria-hidden': true,
      },
        h('rect', { x: '3', y: '4', width: '5', height: '16', rx: '1' }),
        h('rect', { x: '10', y: '4', width: '5', height: '11', rx: '1' }),
        h('rect', { x: '17', y: '4', width: '4', height: '14', rx: '1' }),
      )
    }

    // Bridge panel: selecting the "会话看板" sidebar row mounts this in the main
    // area. We immediately hand off to the right-sidebar board and return the
    // main area to the conversation, so the current session is never replaced.
    function BoardLauncher(props) {
      var onLaunch = props && props.onLaunch
      useEffect(function () {
        if (typeof onLaunch === 'function') onLaunch()
      }, [])
      return null
    }

    function RefreshIcon(props) {
      return h('svg', {
        width: props.width || 13, height: props.height || 13, viewBox: '0 0 16 16', fill: 'currentColor',
        style: props.style, 'aria-hidden': true,
      },
        h('path', { d: 'M13.65 2.35A7 7 0 1 0 15 8h-1.5A5.5 5.5 0 1 1 13.5 6H11v1.5h4.5V3H14v1.4A7 7 0 0 0 13.65 2.35Z' }),
      )
    }

    // Theme-following replacement for native <select>: a styled button whose
    // popup options are drawn with DSW alias tokens, so the list tracks the
    // active system theme instead of Chromium's native control colours.
    function Dropdown(props) {
      var value = props.value
      var options = props.options || []
      var onChange = props.onChange
      var style = props.style || S.select
      var title = props.title
      var disabled = props.disabled
      var onClick = props.onClick
      var placeholder = props.placeholder
      var [open, setOpen] = useState(false)
      var [hover, setHover] = useState(null)
      var rootRef = useRef(null)

      useEffect(function () {
        if (!open) return undefined
        function onDoc(e) {
          if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false)
        }
        function onKey(e) { if (e.key === 'Escape') setOpen(false) }
        document.addEventListener('mousedown', onDoc)
        document.addEventListener('keydown', onKey)
        return function () {
          document.removeEventListener('mousedown', onDoc)
          document.removeEventListener('keydown', onKey)
        }
      }, [open])

      var current = options.find(function (o) { return o.value === value })
      var label = current ? current.label : (placeholder || '')

      return h('div', { ref: rootRef, style: Object.assign({ position: 'relative', display: 'inline-block', maxWidth: '100%' }, disabled ? { opacity: 0.55, cursor: 'not-allowed' } : null) },
        h('button', {
          type: 'button', disabled: !!disabled, title: title,
          style: Object.assign({}, S.selectBase, style),
          onClick: function (e) {
            if (onClick) onClick(e)
            if (!disabled) setOpen(function (v) { return !v })
          },
        },
          h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, label),
          h('span', { style: S.caret }, open ? '▲' : '▼'),
        ),
        open
          ? h('div', { style: S.menu, role: 'listbox' },
            options.map(function (o, i) {
              var active = o.value === value
              var st = Object.assign({}, S.option, active ? S.optionActive : (hover === i ? S.optionHover : null))
              return h('div', {
                key: o.value, role: 'option', 'aria-selected': !!active,
                style: st,
                onMouseEnter: function () { setHover(i) },
                onMouseLeave: function () { setHover(null) },
                onClick: function (e) {
                  e.stopPropagation()
                  setOpen(false)
                  if (typeof onChange === 'function') onChange(o.value)
                },
              }, o.label)
            }),
          )
          : null,
      )
    }

    function BoardPage(props) {
      const {
        useSessions, useSessionStatus, usePanelInfo,
        callRemote, openSession, archiveSession, getWorkspaces, getArchivedIds, subscribeWorkspaces,
        refreshSessions, startSession, cancelSession, renameSession, t,
        inputActions, sessionId,
      } = props

      const [states, setStates] = useState([])
      const [loading, setLoading] = useState(true)
      const [error, setError] = useState('')
      const [workspace, setWorkspace] = useState('')
      const [search, setSearch] = useState('')
      const searchRef = useRef(null)
      const activeTab = useStoreValue(activeTabStore)
      function setActiveTab(tab) { activeTabStore.set(tab) }
      const tabs = useStoreValue(tabStore)
      function tabsOf() {
        // Dynamic tabs are editable: order + labels come from tabStore.
        var arr = tabs
        if (Array.isArray(arr) && arr.length) return arr
        var out = []
        for (var i = 0; i < TAB_KEYS.length; i += 1) out.push({ key: TAB_KEYS[i], label: '' })
        return out
      }
      function labelOf(key) {
        var list = tabsOf()
        for (var i = 0; i < list.length; i += 1) {
          if (list[i] && list[i].key === key) {
            var l = list[i].label
            return l && l.trim() ? l : t(key)
          }
        }
        return t(key)
      }
      // v8 dual position: board can live in the main panel or the right
      // sidebar. The component receives `mode` from the registration that
      // mounted it; the face passes it through `face.position()`. A header
      // toggle switches between the two.
      const mode = props.mode || 'side'
      const inMain = usePanelInfo
        ? usePanelInfo(function (info) { return info.activePanelId === PANEL_ID })
        : mode === 'main'
      const [editMode, setEditMode] = useState(false)
      const [editingTab, setEditingTab] = useState(null)
      const [editDraft, setEditDraft] = useState('')
      const [tabDragKey, setTabDragKey] = useState(null)
      const [tabDrop, setTabDrop] = useState(null)
      const editInputRef = useRef(null)
      const tabDragKeyRef = useRef(null)
      const tabDropRef = useRef(null)
      const skipCommitRef = useRef(false)
      tabDragKeyRef.current = tabDragKey
      tabDropRef.current = tabDrop
      const setPosition = props.setPosition
      function toggleEditMode() {
        setEditMode(function (v) { return !v })
        setEditingTab(null)
        setTabDragKey(null)
        setTabDrop(null)
      }
      function startRenameTab(key) {
        var cur = (tabsOf().find(function (x) { return x && x.key === key }))
        setEditDraft(cur && cur.label ? cur.label : t(key))
        setEditingTab(key)
      }
      function commitRenameTab(key) {
        var v = (editDraft || '').trim()
        var next = tabsOf().map(function (x) {
          return x && x.key === key ? { key: x.key, label: v && v !== t(key) ? v : '' } : x
        })
        if (next.length) tabStore.set(next)
        skipCommitRef.current = true
        setEditingTab(null)
      }
      function moveTabTo(fromKey, toKey, pos) {
        if (fromKey === toKey) return
        var list = tabsOf().slice()
        var from = -1
        for (var i = 0; i < list.length; i += 1) if (list[i].key === fromKey) { from = i; break }
        if (from < 0) return
        var item = list.splice(from, 1)[0]
        var idx = -1
        for (var j = 0; j < list.length; j += 1) if (list[j].key === toKey) { idx = j; break }
        if (idx < 0) return
        if (pos === 'after') idx += 1
        list.splice(idx, 0, item)
        tabStore.set(list)
      }
      function onTabDragStart(e, key) {
        if (!editMode) return
        setEditingTab(null)
        setTabDragKey(key)
        try {
          if (e && e.dataTransfer) {
            e.dataTransfer.effectAllowed = 'move'
            e.dataTransfer.setData('text/plain', 'tb-tab:' + key)
          }
        } catch (_) {}
      }
      function onTabDragOver(e, key) {
        var dk = tabDragKeyRef.current
        if (!dk || dk === key) return
        if (e && e.preventDefault) e.preventDefault()
        try { if (e && e.dataTransfer) e.dataTransfer.dropEffect = 'move' } catch (_) {}
        var pos = 'before'
        var r = e && e.currentTarget && e.currentTarget.getBoundingClientRect ? e.currentTarget.getBoundingClientRect() : null
        if (r) pos = e.clientX - r.left < r.width / 2 ? 'before' : 'after'
        var prev = tabDropRef.current
        if (!prev || prev.key !== key || prev.pos !== pos) setTabDrop({ key: key, pos: pos })
      }
      function onTabDrop(e) {
        if (e && e.preventDefault) e.preventDefault()
        var dk = tabDragKeyRef.current
        var dp = tabDropRef.current
        var key = dp && dp.key ? dp.key : null
        if (dk && key) moveTabTo(dk, key, dp && dp.pos ? dp.pos : 'before')
        setTabDragKey(null)
        setTabDrop(null)
      }
      function onTabDragEnd() {
        setTabDragKey(null)
        setTabDrop(null)
      }
      useEffect(function () {
        if (!editingTab || !editInputRef.current) return
        try { editInputRef.current.focus(); editInputRef.current.select() } catch (_) {}
      }, [editingTab])
      // When the board is shown in the main panel, both entry icons should
      // reflect the open state.
      useEffect(function () {
        if (inMain) boardOpen.set(true)
      }, [inMain])
      const [selected, setSelected] = useState(new Set())
      const [allStatusFilter, setAllStatusFilter] = useState('')
      const [allSort, setAllSort] = useState('time')
      const [toast, setToast] = useState(null)
      const undoRef = useRef(null)
      const [wsTick, setWsTick] = useState(0)
      const [archivedTick, setArchivedTick] = useState(0)
      const [refreshing, setRefreshing] = useState(false)
      // Batch-archive confirmation + progress. archiveJob = {total, done, phase}
      // where phase is 'confirm' | 'running' | 'done'.
      const [archiveJob, setArchiveJob] = useState(null)
      // Batch-stop confirmation + progress. stopJob = {targets, done, phase}
      // where phase is 'confirm' | 'running'.
      const [stopJob, setStopJob] = useState(null)
      // Mixed-selection pin dialog: pinJob = {targets} or null.
      const [pinJob, setPinJob] = useState(null)
      // Single-session edit dialog: editJob = {id, title, col} or null.
      const [editJob, setEditJob] = useState(null)
      // Batch-unfavorite confirmation + progress. favJob = {targets, done, phase}
      // where phase is 'confirm' | 'running'. Mirrors the archive/stop dialogs.
      const [favJob, setFavJob] = useState(null)
      // v4: local pin/drag-order state lives in boardPrefs (module scope) so it
      // survives a tab close/reopen or a refresh; a tick forces re-render when
      // the shared object mutates.
      const [prefsTick, setPrefsTick] = useState(0)
      const [favTick, setFavTick] = useState(0)
      const dragRef = useRef({ id: null, pinned: null, over: null, pos: null })
      // Narrow-panel adaptation: measure our own width and switch density.
      const rootRef = useRef(null)
      const [density, setDensity] = useState('roomy')
      // Mouse-wheel horizontal scrolling for the tab strip: a plain vertical
      // wheel does not move an overflowX container, so translate deltaY into
      // scrollLeft. Native non-passive listener so preventDefault() works.
      const tabsRef = useRef(null)
      useEffect(function () {
        var el = tabsRef.current
        if (!el) return undefined
        function onWheel(e) {
          if (el.scrollWidth <= el.clientWidth) return // no horizontal overflow
          var dy = e.deltaY
          if (!dy) return
          if (e.deltaMode === 1) dy *= 16       // line mode
          else if (e.deltaMode === 2) dy *= el.clientWidth // page mode
          var before = el.scrollLeft
          el.scrollLeft += dy
          if (el.scrollLeft !== before) e.preventDefault()
        }
        el.addEventListener('wheel', onWheel, { passive: false })
        return function () { el.removeEventListener('wheel', onWheel) }
      }, [])
      const [filterOpen, setFilterOpen] = useState(false)
      const [moreOpen, setMoreOpen] = useState(false)
      const [topMoreOpen, setTopMoreOpen] = useState(false)
      useEffect(function () {
        var el = rootRef.current
        if (!el || typeof ResizeObserver === 'undefined') return undefined
        function applyWidth(w) {
          // The right column has a hard floor of RIGHTBAR_MIN=300px and a
          // practical top near 0.7*viewport. Thresholds sit high enough that a
          // narrowed panel actually reaches the "tiny" tier (all buttons in the
          // "..." menu) instead of being stuck showing wrapped inline buttons.
          var d = w >= 460 ? 'roomy' : w >= 390 ? 'compact' : 'tiny'
          setDensity(function (prev) { return prev === d ? prev : d })
        }
        applyWidth(el.clientWidth)
        var ro = new ResizeObserver(function (entries) {
          var cr = entries && entries[0] && entries[0].contentRect
          applyWidth(cr ? cr.width : el.clientWidth)
        })
        ro.observe(el)
        return function () { ro.disconnect() }
      }, [])
      // DSH can only clear completionUnread by opening a session in the main
      // view. A local "已阅" therefore needs its own ack marker, scoped to the
      // current unread episode. Marking read stores a fingerprint of the
      // session's latest activity; if that fingerprint advances while
      // completionUnread is still true, a NEW answer has arrived and the ack is
      // dropped so the session reappears in 待阅. This does NOT rely on a
      // false->true transition, which never happens when the user only marks
      // read from the board (DSH keeps completionUnread true forever).
      // Both maps are mirrored to localStorage so an ack survives a panel
      // refresh / remount. prevUnread is persisted too so the first effect run
      // after a refresh does not mistake an old episode for a new one.
      const ACK_KEY = 'dsh.taskboard.ack'
      const PREVUNREAD_KEY = 'dsh.taskboard.prevUnread'
      function loadAckState() {
        var acked = new Map()
        var prevUnread = new Map()
        try {
          var rawAck = JSON.parse(window.localStorage.getItem(ACK_KEY) || '[]')
          if (Array.isArray(rawAck)) {
            // legacy format: array of ids -> empty fingerprint; invalidated once
            for (var i = 0; i < rawAck.length; i += 1) acked.set(String(rawAck[i]), '')
          } else if (rawAck && typeof rawAck === 'object') {
            for (var k0 of Object.keys(rawAck)) acked.set(k0, String(rawAck[k0] || ''))
          }
        } catch (_) {}
        try {
          var raw = JSON.parse(window.localStorage.getItem(PREVUNREAD_KEY) || '[]')
          if (Array.isArray(raw)) {
            for (var j = 0; j < raw.length; j += 1) prevUnread.set(String(raw[j]), true)
          } else if (raw && typeof raw === 'object') {
            for (var k of Object.keys(raw)) if (raw[k]) prevUnread.set(k, true)
          }
        } catch (_) {}
        return { acked: acked, prevUnread: prevUnread }
      }
      const ackRef = useRef(loadAckState())
      function saveAckState() {
        try {
          var obj = {}
          ackRef.current.acked.forEach(function (fp, id) { obj[id] = fp })
          window.localStorage.setItem(ACK_KEY, JSON.stringify(obj))
          window.localStorage.setItem(PREVUNREAD_KEY, JSON.stringify(Array.from(ackRef.current.prevUnread.keys())))
        } catch (_) {}
      }

      const sessionSnapshot = useSessions ? useSessions(function (s) { return s }) : { ids: [], byId: {} }
      const statusMap = useSessionStatus ? useSessionStatus(function (s) { return s }) : new Map()
      const workspaces = getWorkspaces ? getWorkspaces() : []
      // The board body mounts in two places: the old main panel (activePanelId
      // === PANEL_ID) and the new right-Sidebar tab (activePanelId === null,
      // because the main area keeps the conversation). Load in both.
      const panelActive = usePanelInfo
        ? usePanelInfo(function (info) { return info.activePanelId === PANEL_ID || info.activePanelId === null })
        : true

      useEffect(function () {
        if (!subscribeWorkspaces) return undefined
        return subscribeWorkspaces(function () {
          setWsTick(function (x) { return x + 1 })
          setArchivedTick(function (x) { return x + 1 })
        })
      }, [subscribeWorkspaces])

      useEffect(function () {
        if (!panelActive) return undefined
        let alive = true
        let attempt = 0
        function load() {
          if (!callRemote) return
          attempt += 1
          callRemote('list').then(function (list) {
            if (!alive) return
            setStates(Array.isArray(list) ? list : [])
            setError('')
            setLoading(false)
          }).catch(function (err) {
            if (!alive) return
            var msg = err && err.message ? err.message : String(err)
            if (attempt <= 20 && /not mounted/.test(msg)) {
              setTimeout(load, 250)
              return
            }
            setError(msg)
            setLoading(false)
          })
        }
        load()
        return function () { alive = false }
      }, [callRemote, panelActive])

      useEffect(function () {
        if (!toast) return undefined
        var timer = setTimeout(function () { setToast(null); undoRef.current = null }, 2600)
        return function () { clearTimeout(timer) }
      }, [toast])

      // A completion episode is fingerprinted by the session's latest activity
      // stamp. When a new turn finishes, updatedAt advances even when DSH never
      // toggled completionUnread back to false (the board-only "已阅" case).
      function completionFingerprint(id) {
        var s = sessionSnapshot && sessionSnapshot.byId ? sessionSnapshot.byId[id] : undefined
        return String((s && (s.updatedAt || s.lastActivityAt)) || '')
      }

      // Track completionUnread episodes: a NEW answer clears any previous local
      // ack for that session so it shows up in 待阅 again. We rely on the activity
      // fingerprint rather than a false->true transition, because marking 已阅
      // from the board never lets DSH clear completionUnread, so the flag can
      // stay true across two consecutive tasks on the same session.
      useEffect(function () {
        if (!statusMap || typeof statusMap.forEach !== 'function') return
        var ack = ackRef.current
        var nextPrev = new Map()
        var changed = false
        statusMap.forEach(function (status, id) {
          var unread = !!(status && status.completionUnread === true)
          var was = ack.prevUnread.get(id) === true
          if (unread) {
            var fp = completionFingerprint(id)
            // New episode if the flag just flipped false->true, OR a new answer
            // advanced the activity stamp while the flag stayed true.
            if (!was || (ack.acked.has(id) && ack.acked.get(id) !== fp)) {
              ack.acked.delete(id)
              changed = true
            }
            nextPrev.set(id, true)
          } else {
            if (was) changed = true
            ack.prevUnread.delete(id)
          }
        })
        ack.prevUnread = nextPrev
        if (changed) saveAckState()
      }, [statusMap, sessionSnapshot])

      const ids = sessionSnapshot && sessionSnapshot.ids ? sessionSnapshot.ids : []
      const byId = sessionSnapshot && sessionSnapshot.byId ? sessionSnapshot.byId : {}
      const stateBySession = useMemo(function () {
        var map = new Map()
        for (var i = 0; i < states.length; i += 1) {
          var s = states[i]
          if (s && s.sessionId) map.set(s.sessionId, s.column)
        }
        return map
      }, [states])

      // Single source of truth for a session's PRIMARY column (used by the
      // dropdown and sorting). "reply" (pendingInteraction) and "progress" (a
      // running agent turn) are LIVE signals: they must beat any stored value,
      // and a stale stored 'progress'/'reply' must never pin a finished session.
      // unread/read/done are the manual states the user controls via the dropdown.
      function columnOf(id) {
        var status = statusMap && statusMap.get ? statusMap.get(id) : undefined
        if (status && status.pendingInteraction !== undefined) return 'reply'
        if (status && status.running === true) return 'progress'
        var persisted = stateBySession.get(id)
        // A freshly completed task (completionUnread === true) must show up in
        // 待阅 unless the user explicitly acknowledged THIS episode. The ack is
        // episode-scoped and persisted: a false->true transition clears it, and
        // it now survives a panel refresh. A stale persisted "read/done" from a
        // previous episode must NOT hide a newly completed task, so the live
        // completionUnread signal is checked before the persisted state.
        if (status && status.completionUnread === true && !ackRef.current.acked.has(id)) return 'unread'
        if (persisted === 'read' || persisted === 'done') return persisted
        // Stale live states from an earlier run must not pin a session anywhere.
        if (persisted === 'progress' || persisted === 'reply') return 'unread'
        return persisted || 'unread'
      }

      // A session awaiting a reply is shown in BOTH "in progress" and "needs
      // reply" so it cannot be missed while work is still outstanding.
      function columnsOf(id) {
        var status = statusMap && statusMap.get ? statusMap.get(id) : undefined
        if (status && status.pendingInteraction !== undefined) return ['progress', 'reply']
        return [columnOf(id)]
      }

      function workspaceMembers(wsId, session, id) {
        var ws = null
        for (var i = 0; i < workspaces.length; i += 1) {
          var candidate = workspaces[i]
          if ((candidate.workspaceId || candidate.id) === wsId) { ws = candidate; break }
        }
        if (!ws) return false
        if (Array.isArray(ws.sessionIds) && ws.sessionIds.indexOf(id) !== -1) return true
        if (session.cwd && ws.path && session.cwd.indexOf(ws.path) === 0) return true
        return false
      }

      // Bucket session ids by column, honoring filters. Archived sessions are
      // excluded: DSH keeps them in the raw session list but hides them in its
      // own browser via the workspace snapshot's archivedSessionIds.
      var columns = { reply: [], progress: [], unread: [], read: [], done: [], fav: [] }
      var allIds = []
      var needle = search ? search.toLowerCase() : ''
      var archivedIds = getArchivedIds ? getArchivedIds() : new Set()
      void archivedTick
      void favTick
      for (var idx = 0; idx < ids.length; idx += 1) {
        var id = ids[idx]
        var session = byId[id]
        if (!session) continue
        if (session.blank === true) continue
        if (session.origin === 'subagent') continue
        if (archivedIds.has(id)) continue
        if (workspace && !workspaceMembers(workspace, session, id)) continue
        if (needle) {
          var title = session.title || session.displayTitle || ''
          var project = basename(session.cwd)
          if ((title + ' ' + project).toLowerCase().indexOf(needle) === -1) continue
        }
        var cols = columnsOf(id)
        allIds.push(id)
        for (var ci = 0; ci < cols.length; ci += 1) {
          if (columns[cols[ci]]) columns[cols[ci]].push(id)
        }
        // Favorites are an independent, session-level set shown in the ★ tab.
        if (favorites.has(id)) columns.fav.push(id)
      }

      function applyState(id, column) {
        var previous = states.find(function (s) { return s.sessionId === id })
        // Marking read/done is an explicit acknowledgement of the current
        // completionUnread episode, so the session leaves 待阅 locally. Store
        // the activity fingerprint so a NEW answer (advanced stamp) re-opens it.
        if (column === 'read' || column === 'done') ackRef.current.acked.set(id, completionFingerprint(id))
        else ackRef.current.acked.delete(id)
        saveAckState()
        var optimistic = { sessionId: id, column: column, updatedAt: Date.now() }
        setStates(function (prev) {
          var found = false
          var next = prev.map(function (s) {
            if (s.sessionId === id) { found = true; return optimistic }
            return s
          })
          return found ? next : next.concat([optimistic])
        })
        return callRemote('setState', { sessionId: id, column: column }).then(function (saved) {
          if (saved && saved.sessionId) {
            setStates(function (prev) {
              return prev.map(function (s) { return s.sessionId === id ? saved : s })
            })
          }
        }).catch(function () {
          setStates(function (prev) {
            if (previous) {
              return prev.map(function (s) { return s.sessionId === id ? previous : s })
            }
            return prev.filter(function (s) { return s.sessionId !== id })
          })
          undoRef.current = null
          setToast(t('error'))
        })
      }

      function onRowClick(id) {
        var current = columnOf(id)
        if (!current || current === 'unread') void applyState(id, 'read')
        if (openSession) openSession(id)
      }

      function toggleSelect(id, checked) {
        setSelected(function (prev) {
          var next = new Set(prev)
          if (checked) next.add(id)
          else next.delete(id)
          return next
        })
      }

      function batchMarkRead() {
        var targets = Array.from(selected)
        setSelected(new Set())
        for (var i = 0; i < targets.length; i += 1) {
          void applyState(targets[i], 'read')
        }
      }

      // Step 1: ask for confirmation inside the panel (centered dialog).
      function requestArchive() {
        var targets = Array.from(selected)
        if (targets.length === 0) return
        setArchiveJob({ targets: targets, done: 0, phase: 'confirm' })
      }

      // Step 2: actually archive, reporting progress after each session, then
      // show a completion toast and trigger the same whole-panel refresh effect
      // as the refresh button.
      function runArchive(job) {
        var targets = job.targets
        var done = 0
        setArchiveJob({ targets: targets, done: 0, phase: 'running' })
        setSelected(new Set())
        var pending = Promise.resolve()
        for (var i = 0; i < targets.length; i += 1) {
          (function (sid) {
            pending = pending.then(function () {
              var p = archiveSession ? archiveSession(sid) : Promise.resolve()
              return p.then(function () {
                // Clear the board's own state so the archived session never
                // re-derives back into a tab after DSH re-lists sessions.
                if (callRemote) return callRemote('clear', { sessionId: sid }).catch(function () {})
              })
            }).then(function () {
              done += 1
              setArchiveJob({ targets: targets, done: done, phase: 'running' })
            })
          })(targets[i])
        }
        pending.then(function () {
          setArchiveJob({ targets: targets, done: targets.length, phase: 'done' })
          undoRef.current = null
          setToast(fmtText(t('archiveDone'), 'n', targets.length))
          // Close the dialog and kick off the same refresh as onRefresh(), so
          // the panel data and effect match the refresh button exactly.
          setTimeout(function () {
            setArchiveJob(null)
            setRefreshing(true)
            if (refreshSessions) refreshSessions()
            setTimeout(function () { setRefreshing(false) }, 780)
          }, 500)
        }).catch(function () {
          setArchiveJob(null)
          undoRef.current = null
          setToast(t('archiveError'))
        })
      }

      // Batch stop: confirm inside the panel, then cancel each selected
      // session's running turn via the official ISession.cancel() API, with a
      // progress bar. No undo (a cancelled turn cannot be resumed).
      function requestStop() {
        var targets = Array.from(selected).filter(function (id) {
          var s = byId[id]
          return s && (s.running || columnOf(id) === 'progress')
        })
        if (targets.length === 0) return
        setStopJob({ targets: targets, done: 0, phase: 'confirm' })
      }

      function runStop(job) {
        var targets = job.targets
        var done = 0
        setStopJob({ targets: targets, done: 0, phase: 'running' })
        setSelected(new Set())
        var pending = Promise.resolve()
        for (var i = 0; i < targets.length; i += 1) {
          (function (sid) {
            pending = pending.then(function () {
              var p = cancelSession ? cancelSession(sid) : Promise.resolve(false)
              return Promise.resolve(p).catch(function () { return false })
            }).then(function () {
              done += 1
              setStopJob({ targets: targets, done: done, phase: 'running' })
            })
          })(targets[i])
        }
        pending.then(function () {
          undoRef.current = null
          setToast(fmtText(t('stopDone'), 'n', targets.length))
          setTimeout(function () {
            setStopJob(null)
            setRefreshing(true)
            if (refreshSessions) refreshSessions()
            setTimeout(function () { setRefreshing(false) }, 780)
          }, 500)
        })
      }

      function statusInfo(id, col) {
        var status = statusMap && statusMap.get ? statusMap.get(id) : undefined
        var kind = status && status.pendingInteraction ? status.pendingInteraction.kind : undefined
        if (col === 'reply') {
          if (kind === 'approval') return { label: t('approval'), c: COLORS.reply }
          if (kind === 'question') return { label: t('question'), c: COLORS.question }
          return { label: t('reply'), c: COLORS.reply }
        }
        if (col === 'progress') return { label: t('progress'), c: COLORS.progress }
        if (col === 'read') return { label: t('read'), c: COLORS.read }
        if (col === 'done') return { label: t('done'), c: COLORS.done }
        return { label: t('unread'), c: COLORS.unread }
      }

      function stateChip(id, col) {
        var info = statusInfo(id, col)
        return h('span', {
          style: Object.assign({}, S.state, { color: info.c.fg, borderColor: info.c.fg, background: info.c.bg }),
          className: 'tb-statechip',
        },
          h('span', { style: Object.assign({}, S.stateDot, { background: info.c.fg }) }),
          h('span', { className: 'tb-state-label' }, info.label),
        )
      }

      // Favorites are session-level (not per-tab) and independent of pin/order.
      function isFav(id) { return favorites.has(id) }
      function toggleFav(id) {
        var was = favorites.has(id)
        if (was) favorites.delete(id)
        else favorites.add(id)
        saveFavorites()
        setFavTick(function (x) { return x + 1 })
        setToast(fmtText(was ? t('unfavToast') : t('favToast'), 'n', titleOf(id)))
      }

      // Batch unfavorite: confirm inside the panel, then remove each selected
      // session from the favorites set with a progress bar. No undo (a
      // confirmation already protects this destructive-ish action).
      function requestUnfav() {
        var targets = Array.from(selected).filter(isFav)
        if (targets.length === 0) return
        setFavJob({ targets: targets, done: 0, phase: 'confirm' })
      }
      function runUnfav(job) {
        var targets = job.targets
        var done = 0
        setFavJob({ targets: targets, done: 0, phase: 'running' })
        setSelected(new Set())
        var timer = setInterval(function () {
          if (done < targets.length) {
            favorites.delete(targets[done])
            done += 1
            saveFavorites()
            setFavTick(function (x) { return x + 1 })
            setFavJob({ targets: targets, done: done, phase: 'running' })
          } else {
            clearInterval(timer)
            setFavJob({ targets: targets, done: targets.length, phase: 'done' })
            undoRef.current = null
            setToast(fmtText(t('unfavDone'), 'n', targets.length))
            setTimeout(function () { setFavJob(null) }, 900)
          }
        }, 280)
      }

      // Every pin/order operation is scoped to the active tab via prefsFor().
      function isPinned(id) { return prefsFor(activeTab).pinned.has(id) }

      function titleOf(id) {
        // A title edited in the board overrides the session's own title.
        if (Object.prototype.hasOwnProperty.call(titleOverrides, id)) return titleOverrides[id]
        var s = byId[id] || {}
        return s.title || s.displayTitle || id
      }

      // Start editing: only valid when exactly one row is selected.
      function requestEdit() {
        if (selected.size !== 1) {
          setToast(t('editNeedSingle'))
          return
        }
        var id = Array.from(selected)[0]
        setEditJob({ id: id, title: titleOf(id), col: columnOf(id) })
      }
      // Rename through the official DSH session API so the new title shows up
      // everywhere (workspace list, session switcher, etc.), then apply the
      // chosen status through the existing Remote-backed applyState path.
      function saveEdit() {
        if (!editJob) return
        var id = editJob.id
        var newTitle = (editJob.title || '').trim()
        if (newTitle) {
          // Keep the local override as an immediate fallback (and for the
          // brief window before the DSH list projection updates).
          saveTitleOverride(id, newTitle)
          if (typeof renameSession === 'function') {
            Promise.resolve(renameSession(id, newTitle)).then(function (ok) {
              if (ok !== true) {
                // The host rejected the rename — drop our optimistic override
                // so the board does not disagree with the workspace list.
                try { delete titleOverrides[id]; window.localStorage.setItem(TITLE_KEY, JSON.stringify(titleOverrides)) } catch (_) {}
                setToast(t('archiveError') || 'Rename failed')
              } else if (typeof refreshSessions === 'function') {
                refreshSessions()
              }
            }).catch(function () {})
          }
        }
        if (editJob.col && editJob.col !== columnOf(id)) applyState(id, editJob.col)
        setEditJob(null)
        setSelected(new Set())
        setToast(t('editDone'))
      }

      // Pin/drag state is undoable: snapshot before each change and restore it
      // when the user clicks 撤销 on the toast. The snapshot also records which
      // tab it came from so Undo restores into the right tab.
      function snapshotPrefs() {
        var p = prefsFor(activeTab)
        return { tab: activeTab, pinned: Array.from(p.pinned), order: p.order.slice() }
      }
      function restorePrefs(snap) {
        if (!snap) return
        var p = prefsFor(snap.tab)
        p.pinned = new Set(snap.pinned)
        p.order = snap.order.slice()
        setPrefsTick(function (x) { return x + 1 }); saveBoardPrefs()
      }
      // `snap` is the pre-change snapshot; Undo restores exactly that state.
      function showToast(msg, snap) {
        undoRef.current = snap || null
        setToast(msg)
      }

      function togglePin(id) {
        var p = prefsFor(activeTab)
        var before = snapshotPrefs()
        var was = p.pinned.has(id)
        if (was) p.pinned.delete(id)
        else p.pinned.add(id)
        setPrefsTick(function (x) { return x + 1 }); saveBoardPrefs()
        showToast(fmtText(was ? t('unpinnedToast') : t('pinnedToast'), 'n', titleOf(id)), before)
      }

      function resetOrder() {
        var p = prefsFor(activeTab)
        var before = snapshotPrefs()
        p.pinned.clear()
        p.order = []
        setPrefsTick(function (x) { return x + 1 }); saveBoardPrefs()
        showToast(t('resetOrder'), before)
      }

      function batchPin(pin) {
        var targets = Array.from(selected)
        if (!targets.length) return
        var p = prefsFor(activeTab)
        var before = snapshotPrefs()
        var n = 0
        for (var i = 0; i < targets.length; i += 1) {
          var id = targets[i]
          if (pin && !p.pinned.has(id)) { p.pinned.add(id); n += 1 }
          else if (!pin && p.pinned.has(id)) { p.pinned.delete(id); n += 1 }
        }
        setSelected(new Set())
        setPrefsTick(function (x) { return x + 1 }); saveBoardPrefs()
        showToast(fmtText(pin ? t('batchPinnedToast') : t('batchUnpinnedToast'), 'n', n), before)
      }

      // Merged pin/unpin button: label and action derive from the selected rows'
      // pin state. Mixed selection uses a dialog to let the user choose.
      function selectedPinState() {
        var hasPinned = false, hasPlain = false
        var p = prefsFor(activeTab)
        selected.forEach(function (id) {
          if (p.pinned.has(id)) hasPinned = true
          else hasPlain = true
        })
        if (hasPinned && hasPlain) return 'mixed'
        if (hasPinned) return 'allPinned'
        return 'allPlain'
      }
      function pinActionLabel() {
        var s = selectedPinState()
        if (s === 'mixed') return t('pinOperation')
        return s === 'allPinned' ? t('batchUnpin') : t('batchPin')
      }
      function requestPinAction() {
        if (selectionCount === 0) return
        var s = selectedPinState()
        if (s === 'mixed') setPinJob({ targets: Array.from(selected) })
        else batchPin(s === 'allPlain')
      }
      function confirmPinAction(pin) {
        var job = pinJob
        setPinJob(null)
        if (!job) return
        var p = prefsFor(activeTab)
        var before = snapshotPrefs()
        var n = 0
        for (var i = 0; i < job.targets.length; i += 1) {
          var id = job.targets[i]
          if (pin && !p.pinned.has(id)) { p.pinned.add(id); n += 1 }
          else if (!pin && p.pinned.has(id)) { p.pinned.delete(id); n += 1 }
        }
        setSelected(new Set())
        setPrefsTick(function (x) { return x + 1 }); saveBoardPrefs()
        showToast(fmtText(pin ? t('batchPinnedToast') : t('batchUnpinnedToast'), 'n', n), before)
      }

      // Place `id` before/after `targetId` and (optionally) move it between the
      // pinned and normal zones. Cross-zone drops auto-pin / auto-unpin.
      function moveWithin(id, targetId, position, targetPinned, targetWasPinnedZone) {
        if (id === targetId) return
        var p = prefsFor(activeTab)
        var seq = p.order.slice()
        for (var i = 0; i < activeList.length; i += 1) {
          if (seq.indexOf(activeList[i]) === -1) seq.push(activeList[i])
        }
        var from = seq.indexOf(id)
        if (from !== -1) seq.splice(from, 1)
        var to = seq.indexOf(targetId)
        if (to === -1) seq.push(id)
        else seq.splice(position === 'after' ? to + 1 : to, 0, id)
        p.order = seq
        if (targetPinned !== undefined) {
          if (targetPinned) p.pinned.add(id)
          else p.pinned.delete(id)
        }
        setPrefsTick(function (x) { return x + 1 }); saveBoardPrefs()
      }

      function dragNoDrag(e) {
        var el = e && e.target
        if (!el || !el.closest) return false
        return !!el.closest('input, button, [role="button"]')
      }

      function onDragStart(e, id) {
        if (dragNoDrag(e)) {
          if (e && e.preventDefault) e.preventDefault()
          return
        }
        dragRef.current = { id: id, pinned: isPinned(id), over: null, pos: null, overZone: null }
        if (e && e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'copyMove'
          var s = byId[id] || {}
          var title = titleOf(id)
          var proj = basename(s.cwd || '')
          var stamp = s.updatedAt ? fmtTime(s.updatedAt) : ''
          // Structured payload for composer quote insertion. Board-internal
          // reordering uses dragRef and never reads dataTransfer, so this is
          // purely for the drop-into-composer case.
          try {
            e.dataTransfer.setData(DRAG_MIME, JSON.stringify({
              id: id, title: title, proj: proj, time: stamp, cwd: s.cwd || '',
            }))
          } catch (_) {}
          // Readable fallback if the structured MIME is unavailable (e.g. a
          // drop onto a plain text target). Never a bare session id.
          try { e.dataTransfer.setData('text/plain', t('quoteLabel') + '：' + title) } catch (_) {}
        }
      }
      function onDragOver(e, id, zone) {
        var d = dragRef.current
        if (!d.id) return
        if (e && e.preventDefault) e.preventDefault()
        var pos = 'after'
        if (id && e && e.currentTarget && e.currentTarget.getBoundingClientRect) {
          var rect = e.currentTarget.getBoundingClientRect()
          pos = (e.clientY - rect.top) < rect.height / 2 ? 'before' : 'after'
        }
        if (d.over !== id || d.pos !== pos || d.overZone !== zone) {
          d.over = id
          d.pos = pos
          d.overZone = zone
          setPrefsTick(function (x) { return x + 1 }); saveBoardPrefs()
        }
      }
      function onDrop(e) {
        var d = dragRef.current
        if (d.id) {
          var before = snapshotPrefs()
          var wasPinned = isPinned(d.id)
          var zone = d.overZone
          var targetId = d.over
          if (!targetId) {
            var zoneIds = zone === 'pinned' ? pinnedList : normalList
            if (zoneIds.length) targetId = zoneIds[zoneIds.length - 1]
          }
          if (targetId) {
            moveWithin(d.id, targetId, d.pos || 'after', zone === 'pinned')
          } else {
            // Empty zone: just flip the pin and append to the order tail.
            var p = prefsFor(activeTab)
            if (zone === 'pinned') p.pinned.add(d.id)
            else p.pinned.delete(d.id)
            var seq = p.order.filter(function (x) { return x !== d.id })
            seq.push(d.id)
            p.order = seq
            setPrefsTick(function (x) { return x + 1 }); saveBoardPrefs()
          }
          var msg
          if (!wasPinned && zone === 'pinned') msg = fmtText(t('movedInToast'), 'n', titleOf(d.id))
          else if (wasPinned && zone !== 'pinned') msg = fmtText(t('movedOutToast'), 'n', titleOf(d.id))
          else msg = fmtText(t('movedToast'), 'n', titleOf(d.id))
          showToast(msg, before)
        }
        dragRef.current = { id: null, pinned: null, over: null, pos: null, overZone: null }
        if (e && e.preventDefault) e.preventDefault()
      }
      function onDragEnd() {
        dragRef.current = { id: null, pinned: null, over: null, pos: null, overZone: null }
        setPrefsTick(function (x) { return x + 1 }); saveBoardPrefs()
      }

      // ---- Drag a board row into the current session composer ---------------
      // The board body is a session-scoped right-Sidebar tab, so `inputActions`
      // and `sessionId` refer to the *current* conversation. Dropping a row on
      // [data-composer-input] inserts an atomic quote chip (sent as a Markdown
      // blockquote) instead of the raw text/plain session id.
      useEffect(function () {
        if (!inputActions || typeof inputActions.insertQuote !== 'function') return undefined

        function quotePayloadFrom(dataTransfer) {
          if (!dataTransfer || typeof dataTransfer.getData !== 'function') return null
          try {
            var raw = dataTransfer.getData(DRAG_MIME)
            if (!raw) return null
            var data = JSON.parse(raw)
            if (!data || !data.id) return null
            return data
          } catch (_) {
            return null
          }
        }

        function onDragOverCapture(e) {
          if (!e.target || !e.target.closest || !e.target.closest('[data-composer-input]')) return
          if (!e.dataTransfer || e.dataTransfer.types.indexOf(DRAG_MIME) < 0) return
          if (e.preventDefault) e.preventDefault()
          if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
        }

        // DSH's insertQuote() inserts the quote at the draft end but its
        // facade.focus() can leave the caret in front of the (non-editable)
        // quote decorator. Explicitly place the caret at the very end of the
        // composer so typing continues *after* the inserted quote chip, which
        // is what users expect when dragging a session in.
        function caretToEnd(el) {
          setTimeout(function () {
            try {
              if (!el || !document.contains(el)) {
                el = document.querySelector('[data-composer-input]')
              }
              if (!el) return
              el.focus({ preventScroll: true })
              var range = document.createRange()
              range.selectNodeContents(el)
              range.collapse(false)
              var sel = window.getSelection && window.getSelection()
              if (sel) {
                sel.removeAllRanges()
                sel.addRange(range)
              }
            } catch (_) {}
          }, 0)
        }

        function onDropCapture(e) {
          if (!e.target || !e.target.closest || !e.target.closest('[data-composer-input]')) return
          var composerEl = e.target.closest('[data-composer-input]')
          var data = quotePayloadFrom(e.dataTransfer)
          if (!data) return
          // Stop before Lexical's own drop handler, otherwise text/plain would
          // be inserted as ordinary text alongside the quote.
          if (e.stopPropagation) e.stopPropagation()
          if (e.preventDefault) e.preventDefault()

          var s = byId[data.id] || {}
          var title = s.title || s.displayTitle || data.title || data.id
          var project = data.proj || basename(s.cwd || (data.cwd || ''))
          var stamp = data.time || (s.updatedAt ? fmtTime(s.updatedAt) : '')

          // Quote body: DSH's formatQuoteText prefixes each line with "> "
          // when composing the message, so keep raw text here (no manual "> ").
          var body = t('quoteLabel') + '：' + title + '\n'
          if (project) body += t('project') + '：' + project + '\n'
          if (stamp) body += t('time') + '：' + stamp
          var summary = {
            label: t('quoteLabel'),
            title: title,
            detail: [project, stamp].filter(Boolean).join(' · '),
            body: body,
          }
          try {
            var inserted = inputActions.insertQuote(body, summary)
            // Only override the caret when the quote was actually accepted.
            if (inserted !== false) caretToEnd(composerEl)
          } catch (err) {
            console.error('[taskboard] insertQuote failed', err)
          }
          dragRef.current = { id: null, pinned: null, over: null, pos: null, overZone: null }
        }

        // Capture phase: run before the composer's own drop listener.
        document.addEventListener('dragover', onDragOverCapture, true)
        document.addEventListener('drop', onDropCapture, true)
        return function () {
          document.removeEventListener('dragover', onDragOverCapture, true)
          document.removeEventListener('drop', onDropCapture, true)
        }
      }, [inputActions, sessionId, byId, t])

      function onRowKeyDown(e, id) {
        if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
        if (e.preventDefault) e.preventDefault()
        var zoneIds = isPinned(id) ? pinnedList : normalList
        var pos = zoneIds.indexOf(id)
        var swap = e.key === 'ArrowUp' ? pos - 1 : pos + 1
        if (swap < 0 || swap >= zoneIds.length) return
        var before = snapshotPrefs()
        moveWithin(id, zoneIds[swap], e.key === 'ArrowUp' ? 'before' : 'after', undefined)
        showToast(fmtText(t('movedToast'), 'n', titleOf(id)), before)
      }

      // Selection is available on every tab: it powers the per-tab batch
      // action (mark read / stop / archive), pin, and the edit action, which
      // now lives on all tabs and needs a single selected row.
      const showSelection = true

      function renderRow(id, zone, pinIndex) {
        var session = byId[id] || {}
        var title = titleOf(id)
        var project = basename(session.cwd) || t('noProject')
        var initial = (title || '?').charAt(0).toUpperCase()
        var currentCol = columnOf(id)
        var isSelected = selected.has(id)
        var pinned = isPinned(id)
        var faved = isFav(id)
        var d = dragRef.current
        var dragging = d.id === id
        var dropCls = d.over === id ? (d.pos === 'before' ? S.dropBefore : S.dropAfter) : null
        // Always start from S.row: S.rowSelected is only an overlay (border/
        // background). Using it in place of S.row dropped the flex layout,
        // padding, border width and radius, so a checked row fell apart.
        // Supply an explicit off-state too so React swaps values both ways
        // instead of clearing borderColor back to currentColor on uncheck.
        var selectStyle = isSelected ? S.rowSelected : S.rowSelectedOff
        var rowStyle = Object.assign({}, S.row, selectStyle, pinned ? S.rowPinned : null, dropCls, dragging ? S.rowDragging : null)
        var z = zone || (pinned ? 'pinned' : 'normal')
        return h('div', {
          key: id,
          style: rowStyle,
          className: 'tb-row',
          tabIndex: 0,
          draggable: true,
          onClick: function () { onRowClick(id) },
          onFocus: function (e) { if (e.currentTarget.classList) e.currentTarget.classList.add('tb-focused') },
          onBlur: function (e) { if (e.currentTarget.classList) e.currentTarget.classList.remove('tb-focused') },
          onDragStart: function (e) { onDragStart(e, id) },
          onDragOver: function (e) { onDragOver(e, id, z) },
          onDrop: function (e) { onDrop(e) },
          onDragEnd: onDragEnd,
          onKeyDown: function (e) { onRowKeyDown(e, id) },
        },
          h('span', { style: S.rowHoverBar, className: 'tb-hoverbar' }),
          showSelection
            ? h('input', {
              type: 'checkbox', style: S.ck, checked: isSelected,
              'data-tb-nodrag': '1',
              onClick: function (event) { event.stopPropagation() },
              onChange: function (event) { toggleSelect(id, event.target.checked) },
            })
            : null,
          h('div', { style: S.rowTools, className: 'tb-drag' },
            h('span', {
              style: S.dragHandle, title: t('dragSort'),
              onClick: function (e) { e.stopPropagation() },
            }, '⋮⋮'),
          ),
          h('span', { style: S.avatar, className: 'tb-avatar' }, initial),
          h('div', { style: S.rowMain, className: 'tb-main' },
            h('div', { style: S.rowTitle, className: 'tb-title' }, title, pinned
              ? h('span', { style: S.pinLabel }, h('span', { style: S.pinOrder }, String(pinIndex || 1)), ' ' + t('pinned'))
              : null),
            h('div', { style: S.rowMeta, className: 'tb-meta' },
              h('span', {}, project),
              h('span', { className: 'tb-time' }, fmtTime(session.updatedAt)),
            ),
          ),
          h('div', { style: S.rowEnd },
            stateChip(id, currentCol),
            h('button', {
              type: 'button',
              style: faved ? Object.assign({}, S.favBtn, S.favBtnOn) : S.favBtn,
              title: faved ? t('unfavorite') : t('favorite'),
              'aria-label': faved ? t('unfavorite') : t('favorite'),
              'data-tb-nodrag': '1',
              onClick: function (e) { e.stopPropagation(); toggleFav(id) },
            },
              h('svg', { width: '14', height: '14', viewBox: '0 0 24 24',
                fill: faved ? 'currentColor' : 'none', stroke: 'currentColor', strokeWidth: '2',
                strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
                h('path', { d: 'M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z' }),
              ),
            ),
            h('button', {
              type: 'button',
              style: pinned ? Object.assign({}, S.pinBtn, S.pinBtnOn) : S.pinBtn,
              title: pinned ? t('unpin') : t('pin'),
              'aria-label': pinned ? t('unpin') : t('pin'),
              'data-tb-nodrag': '1',
              onClick: function (e) { e.stopPropagation(); togglePin(id) },
            },
              h('svg', { width: '14', height: '14', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
                h('path', { d: 'M12 19V5M5 12l7-7 7 7' }),
              ),
            ),
          ),
        )
      }

      function groupHeader(label, count, zone) {
        var d = dragRef.current
        var active = d.id && d.overZone === zone && !d.over
        var headStyle = zone === 'pinned' ? Object.assign({}, S.groupHead, S.groupHeadPinned) : S.groupHead
        if (active) headStyle = Object.assign({}, headStyle, S.groupDropActive)
        return h('div', {
          key: 'head-' + zone,
          style: headStyle,
          onDragOver: function (e) { onDragOver(e, null, zone) },
          onDrop: function (e) { onDrop(e) },
        }, label, ' · ', String(count))
      }

      function renderGroups() {
        if (activeTab !== 'all') {
          // A pinned session still belongs to this tab (the tab count comes from
          // columns[activeTab], which includes it). Render the whole activeList —
          // the sort above already floats pinned rows to the top — otherwise a
          // pinned row would be counted but never shown.
          if (!activeList.length) {
            var emptyZoneStyle = dGroupActive('normal')
            var emptyMsg = activeTab === 'fav'
              ? (loading ? t('loading') : t('favEmptyHint'))
              : (loading ? t('loading') : t('empty'))
            return h('div', { style: Object.assign({}, S.empty, emptyZoneStyle),
              onDragOver: function (e) { onDragOver(e, null, 'normal') },
              onDrop: function (e) { onDrop(e) },
            }, emptyMsg)
          }
          return activeList.map(function (id) { return renderRow(id, isPinned(id) ? 'pinned' : 'normal', 0) })
        }
        if (!pinnedList.length && !normalList.length) {
          return h('div', { style: S.empty }, loading ? t('loading') : t('empty'))
        }
        var out = []
        if (pinnedList.length) {
          out.push(h('div', { key: 'ph', style: groupDropStripStyle('pinned'),
            onDragOver: function (e) { onDragOver(e, null, 'pinned') },
            onDrop: function (e) { onDrop(e) },
          }))
          for (var pi = 0; pi < pinnedList.length; pi += 1) out.push(renderRow(pinnedList[pi], 'pinned', pi + 1))
        } else {
          out.push(h('div', { key: 'ph', style: groupDropStripStyle('pinned'),
            onDragOver: function (e) { onDragOver(e, null, 'pinned') },
            onDrop: function (e) { onDrop(e) },
          }))
        }
        if (normalList.length) {
          out.push(groupHeader(t('all'), normalList.length, 'normal'))
          for (var ni = 0; ni < normalList.length; ni += 1) out.push(renderRow(normalList[ni], 'normal', 0))
        } else {
          out.push(h('div', { key: 'nh', style: dGroupActive('normal'),
            onDragOver: function (e) { onDragOver(e, null, 'normal') },
            onDrop: function (e) { onDrop(e) },
          }, t('all'), ' · 0'))
        }
        return out
      }

      function dGroupActive(zone) {
        var d = dragRef.current
        if (d.id && d.overZone === zone && !d.over) {
          return Object.assign({}, S.groupHead, S.groupDropActive)
        }
        return S.groupHead
      }

      // Invisible-but-droppable strip used in place of the pinned group label.
      // It only grows/highlights while a row is being dragged over that zone.
      function groupDropStripStyle(zone) {
        var d = dragRef.current
        var active = d.id && d.overZone === zone && !d.over
        return active
          ? Object.assign({}, S.groupDropStrip, S.groupDropActive, { height: '12px' })
          : S.groupDropStrip
      }

      var STATUS_ORDER = COLUMNS // ['reply','progress','unread','read','done']
      var activeList = (activeTab === 'all' ? allIds : (columns[activeTab] || [])).slice()
      if (activeTab === 'all') {
        if (allStatusFilter) {
          activeList = activeList.filter(function (id) {
            var cols = columnsOf(id)
            return cols.indexOf(allStatusFilter) !== -1
          })
        }
        activeList.sort(function (a, b) {
          if (allSort === 'time') {
            var ta = (byId[a] && byId[a].updatedAt) || 0
            var tb = (byId[b] && byId[b].updatedAt) || 0
            return tb - ta
          }
          var ca = columnOf(a)
          var cb = columnOf(b)
          var ia = STATUS_ORDER.indexOf(ca)
          var ib = STATUS_ORDER.indexOf(cb)
          if (ia === -1) ia = STATUS_ORDER.length
          if (ib === -1) ib = STATUS_ORDER.length
          if (ia !== ib) return ia - ib
          var ta2 = (byId[a] && byId[a].updatedAt) || 0
          var tb2 = (byId[b] && byId[b].updatedAt) || 0
          return tb2 - ta2
        })
      }

      // v5: apply this tab's drag order (prefsFor(activeTab).order) as a stable
      // ranking within each pin zone, then pin all pinned rows to the top. Pin
      // and order are scoped per tab: a pin in one tab never affects another.
      var tabPrefs = prefsFor(activeTab)
      var rank = {}
      for (var oi = 0; oi < tabPrefs.order.length; oi += 1) rank[tabPrefs.order[oi]] = oi
      activeList.sort(function (a, b) {
        var pa = isPinned(a) ? 0 : 1
        var pb = isPinned(b) ? 0 : 1
        if (pa !== pb) return pa - pb
        // When the user explicitly chose "按时间排序", a stale drag rank must
        // not silently override it — but ONLY among normal (non-pinned) rows.
        // Pinned rows keep their drag rank so time sorting never disturbs the
        // user's pinned ordering.
        var ra = rank[a] === undefined ? 1000000 : rank[a]
        var rb = rank[b] === undefined ? 1000000 : rank[b]
        if (activeTab === 'all' && allSort === 'time' && pa !== 0) {
          return ((byId[b] && byId[b].updatedAt) || 0) - ((byId[a] && byId[a].updatedAt) || 0)
        }
        if (ra !== rb) return ra - rb
        return 0
      })
      var pinnedList = activeList.filter(isPinned)
      var normalList = activeList.filter(function (id) { return !isPinned(id) })

      function onRefresh() {
        if (refreshing) return
        setRefreshing(true)
        if (refreshSessions) refreshSessions()
        setTimeout(function () { setRefreshing(false) }, 780)
      }

      var selectionCount = selected.size
      var batchLabel = activeTab === 'unread' ? t('batchMarkRead') : t('batchArchive')

      // Three-state select-all over the currently visible (filtered+sorted) rows.
      var visibleIds = activeList.slice()
      var selInView = visibleIds.filter(function (id) { return selected.has(id) }).length
      var selectAllChecked = visibleIds.length > 0 && selInView === visibleIds.length
      var selectAllIndeterminate = selInView > 0 && selInView < visibleIds.length
      function toggleSelectAll(checked) {
        var next = new Set(selected)
        for (var i = 0; i < visibleIds.length; i += 1) {
          if (checked) next.add(visibleIds[i])
          else next.delete(visibleIds[i])
        }
        setSelected(next)
      }
      // Set indeterminate via a ref callback (React has no indeterminate prop).
      function selAllRef(el) {
        if (el) el.indeterminate = selectAllIndeterminate
      }

      // Build the batch-button list: background-colored (primary) action first,
      // then the merged pin action, then reset. At most 3 are shown inline; the
      // rest fall into the "..." menu. Select-all stays on the left and is not
      // counted as a button.
      var maxButtons = density === 'roomy' ? 3 : density === 'compact' ? 2 : 0
      var batchButtons = []
      if (activeTab === 'unread') {
        batchButtons.push({ key: 'primary', label: t('batchMarkRead'), primary: true, needSel: true, run: batchMarkRead })
      } else if (activeTab === 'progress') {
        batchButtons.push({ key: 'primary', label: t('batchStop'), primary: true, needSel: true, run: requestStop })
      } else if (activeTab === 'all') {
        batchButtons.push({ key: 'primary', label: t('batchArchive'), primary: true, needSel: true, run: requestArchive })
      } else if (activeTab === 'fav') {
        batchButtons.push({ key: 'primary', label: t('batchUnfav'), primary: true, needSel: true, run: requestUnfav })
      }
      if (showSelection) {
        batchButtons.push({ key: 'togglePin', label: pinActionLabel(), primary: false, needSel: true, run: requestPinAction })
      }
      // Edit is available on every tab: select exactly one session and edit
      // its title/status. Kept after the pin action so the primary action and
      // pin stay grouped the same way across tabs.
      batchButtons.push({ key: 'edit', label: t('edit'), primary: false, needSel: true, run: requestEdit })
      batchButtons.push({ key: 'resetOrder', label: t('resetOrder'), primary: false, needSel: false, run: resetOrder })
      var inlineButtons = batchButtons.slice(0, maxButtons)
      var overflowButtons = batchButtons.slice(maxButtons)

      return h('div', {
        ref: rootRef,
        style: S.root,
        className: 'tb-root tb-density-' + density + (refreshing ? ' tb-refreshing' : ''),
      },
        h('style', {}, V4_CSS + '\n' + RESPONSIVE_CSS + '\n' + V78_CSS),
        h('div', { style: S.progressWrap, className: 'tb-progress' }, h('i', { style: S.progressBar })),
        h('div', { style: S.progressGlow, className: 'tb-progress-glow' }),
        h('div', { style: S.body, className: 'tb-body' },
        h('div', { style: S.topbar },
          h('div', { style: S.titleBox },
            h('span', { style: S.title }, t('title')),
          ),
          h('div', { style: S.actions, className: 'tb-topactions' },
            h('button', {
              type: 'button', className: 'tb-topaction', onClick: onRefresh,
              style: Object.assign({}, S.btn, { display: 'inline-flex', alignItems: 'center', gap: '6px' }),
            },
              h(RefreshIcon, { style: Object.assign({}, S.refreshIco, { transform: refreshing ? 'rotate(360deg)' : 'none' }) }),
              t('refresh'),
            ),
            h('button', {
              type: 'button', className: 'tb-topaction',
              title: t('movePosition'),
              onClick: function () { if (typeof setPosition === 'function') setPosition(inMain ? 'side' : 'main') },
              style: S.btn,
            }, '⇥ ' + t(inMain ? 'moveToSide' : 'moveToMain')),
            h('button', {
              type: 'button', className: 'tb-topaction',
              title: editMode ? t('panelEditHint') : t('panelEdit'),
              onClick: toggleEditMode,
              style: editMode ? S.btnPrimary : S.btn,
            }, (editMode ? '✓ ' : '') + t('panelEdit')),
            h('button', {
              type: 'button', className: 'tb-topaction', style: S.btnPrimary,
              onClick: function () { if (startSession) startSession() },
            }, t('newSession')),
            h('div', { className: 'tb-topmore' },
              h('button', {
                type: 'button', style: Object.assign({}, S.btn, { padding: '3px 8px', fontSize: '12px' }),
                title: t('more'),
                onClick: function () { setTopMoreOpen(function (v) { return !v }) },
              }, '⋯'),
              h('div', { className: 'tb-toppop' + (topMoreOpen ? ' tb-open' : '') },
                h('button', {
                  type: 'button', style: Object.assign({}, S.btn, { padding: '4px 8px', fontSize: '11px', textAlign: 'left' }),
                  onClick: function () { setTopMoreOpen(false); onRefresh() },
                }, t('refresh')),
                h('button', {
                  type: 'button', style: Object.assign({}, S.btn, { padding: '4px 8px', fontSize: '11px', textAlign: 'left' }),
                  onClick: function () { setTopMoreOpen(false); if (typeof setPosition === 'function') setPosition(inMain ? 'side' : 'main') },
                }, '⇥ ' + t(inMain ? 'moveToSide' : 'moveToMain')),
                h('button', {
                  type: 'button', style: Object.assign({}, S.btn, { padding: '4px 8px', fontSize: '11px', textAlign: 'left' }),
                  onClick: function () { setTopMoreOpen(false); toggleEditMode() },
                }, t('panelEdit')),
                h('button', {
                  type: 'button', style: Object.assign({}, S.btn, { padding: '4px 8px', fontSize: '11px', textAlign: 'left' }),
                  onClick: function () { setTopMoreOpen(false); if (startSession) startSession() },
                }, t('newSession')),
              ),
            ),
          ),
        ),
        editMode ? h('div', { style: { display: 'flex', alignItems: 'center', gap: '7px', padding: '7px 20px', fontSize: '11px', color: 'var(--dsw-alias-brand-primary, #3370ff)', background: 'rgba(51,112,255,.08)', borderBottom: '1px solid rgba(51,112,255,.22)', flexShrink: 0 }, className: 'tb-editbar' },
          h('span', { style: { width: '7px', height: '7px', borderRadius: '50%', background: 'var(--dsw-alias-brand-primary, #3370ff)', flexShrink: 0 }, className: 'tb-pulse' }),
          h('b', {}, t('panelEditHint')),
          h('span', {}, ' · ' + t('panelEditHelp')),
        ) : null,
        h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '10px', padding: '0 20px 14px', flexShrink: 0 }, className: 'tb-stats' },
          tabsOf().filter(function (x) { return x && x.key !== 'all' }).map(function (x) {
            var key = x.key
            var cnt = key === 'all' ? allIds.length : (columns[key] || []).length
            var dotColor = key === 'progress' ? '#4f63d8' : key === 'reply' ? '#f2853c' : key === 'unread' ? '#e3b414' : key === 'fav' ? '#e9a416' : 'var(--dsw-alias-label-tertiary)'
            return h('button', {
              key: key, type: 'button',
              className: 'tb-stat' + (activeTab === key ? ' tb-on' : ''),
              style: { border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '12px', background: 'transparent', color: 'var(--dsw-alias-label-primary)', cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit', padding: '14px 16px', display: 'inline-flex', alignItems: 'center', gap: '10px' },
              onClick: function () { setActiveTab(key); setSelected(new Set()) },
            },
              h('span', { className: 'tb-n', style: { fontSize: '26px', fontWeight: 700, lineHeight: 1.05 } }, String(cnt)),
              h('span', { className: 'tb-l', style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)', minWidth: 0, maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                h('span', { className: 'tb-dot', style: { width: '8px', height: '8px', borderRadius: '50%', background: dotColor, flexShrink: 0, display: 'inline-block' } }),
                labelOf(key),
              ),
            )
          }),
        ),
        h('div', { style: Object.assign({}, S.filterbar, { flexWrap: 'wrap' }), className: 'tb-filterbar' },
          h(Dropdown, {
            style: Object.assign({}, S.select, { maxWidth: '180px' }),
            value: workspace,
            onChange: function (v) { setWorkspace(v) },
            options: [{ value: '', label: t('allWorkspaces') }].concat(
              workspaces.map(function (ws) {
                var key = ws.workspaceId || ws.id
                var label = ws.title || basename(ws.path) || key
                return { value: key, label: label }
              }),
            ),
          }),
          h('div', { style: S.searchWrap },
            h('input', {
              ref: searchRef,
              style: Object.assign({}, S.input, { minWidth: '0', width: '100%', paddingRight: '26px' }),
              className: 'tb-search',
              type: 'text',
              value: search,
              placeholder: t('search'),
              onChange: function (event) { setSearch(event.target.value) },
            }),
            search
              ? h('button', {
                type: 'button',
                className: 'tb-search-clear',
                title: t('clearSearch'),
                style: S.searchClear,
                onClick: function () {
                  setSearch('')
                  if (searchRef.current) searchRef.current.focus()
                },
              }, '×')
              : null,
          ),
          h('button', {
            type: 'button',
            className: 'tb-filtermore',
            style: Object.assign({}, S.btn, { padding: '3px 8px', fontSize: '11px' }),
            onClick: function () { setFilterOpen(function (v) { return !v }) },
          }, t('filterMore') + ' ' + (filterOpen ? '▲' : '▼')),
          h('div', {
            className: 'tb-filtercontrols' + (filterOpen ? ' tb-open' : ''),
          },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', width: '100%' } },
            activeTab === 'all'
              ? h(Dropdown, {
                style: S.select,
                value: allStatusFilter,
                onChange: function (v) { setAllStatusFilter(v) },
                options: [{ value: '', label: t('filterAll') }].concat(
                  COLUMNS.map(function (col) { return { value: col, label: t(col) } }),
                ),
              })
              : null,
            activeTab === 'all'
              ? h(Dropdown, {
                style: S.select,
                value: allSort,
                onChange: function (v) { setAllSort(v) },
                options: [
                  { value: 'status', label: t('sortStatus') },
                  { value: 'time', label: t('sortTime') },
                ],
              })
              : null,
            ),
          ),
        ),
        h('div', { ref: tabsRef, style: S.tabs, className: 'tb-tabs' + (editMode ? ' tb-editmode' : '') },
          tabsOf().map(function (item) {
            var tab = item.key
            var count = tab === 'all' ? allIds.length : (columns[tab] || []).length
            var isActive = activeTab === tab
            var isEditing = editMode && editingTab === tab
            var isDragging = editMode && tabDragKey === tab
            var dropPos = editMode && tabDrop && tabDrop.key === tab ? tabDrop.pos : null
            var tabCls = 'tb-tab' + (isActive ? ' tb-tab-on' : '') + (isDragging ? ' tb-tabdragging' : '') +
              (dropPos === 'before' ? ' tb-dropbefore' : '') + (dropPos === 'after' ? ' tb-dropafter' : '')
            var tabStyle = isActive ? Object.assign({}, S.tab, S.tabActive) : S.tab
            if (isEditing) {
              return h('span', {
                key: tab, style: Object.assign({}, tabStyle, { cursor: 'default' }), className: tabCls,
              },
                h('input', {
                  ref: editInputRef, type: 'text', className: 'tb-tabedit',
                  value: editDraft,
                  onChange: function (e) { setEditDraft(e.target.value) },
                  onKeyDown: function (e) {
                    if (e.key === 'Enter') { e.preventDefault(); commitRenameTab(tab) }
                    else if (e.key === 'Escape') { skipCommitRef.current = true; setEditingTab(null) }
                  },
                  onBlur: function () {
                    if (skipCommitRef.current) { skipCommitRef.current = false; return }
                    commitRenameTab(tab)
                  },
                  onClick: function (e) { e.stopPropagation() },
                }),
                h('span', { className: 'tb-edit-hint' }, t('enterSave')),
              )
            }
            return h('button', {
              key: tab, type: 'button', style: tabStyle, className: tabCls,
              draggable: editMode ? true : undefined,
              onDragStart: function (e) { onTabDragStart(e, tab) },
              onDragOver: function (e) { onTabDragOver(e, tab) },
              onDrop: onTabDrop,
              onDragEnd: onTabDragEnd,
              onClick: function (e) {
                if (editMode && e && e.target && e.target.closest && e.target.closest('.tb-tbtn, .tb-tabgrip, .tb-tabedit')) return
                if (editingTab) { setEditingTab(null); return }
                setActiveTab(tab); setSelected(new Set())
              },
            },
              editMode ? h('span', { className: 'tb-tabgrip', title: t('tabDrag') }, '⋮⋮') : null,
              h('span', { className: 'tb-tico' }, tabIcon(tab)),
              h('span', {
                className: 'tb-tname',
                title: editMode ? t('tabHoverTitle') : undefined,
                onDoubleClick: function (e) {
                  if (!editMode) return
                  e.stopPropagation()
                  startRenameTab(tab)
                },
              }, labelOf(tab)),
              h('span', { className: 'tb-tabnum', style: isActive ? Object.assign({}, S.tabCount, S.tabCountActive) : S.tabCount }, String(count)),
              editMode ? h('span', {
                className: 'tb-tbtn', title: t('editTab'), role: 'button', tabIndex: 0,
                onClick: function (e) { e.stopPropagation(); startRenameTab(tab) },
                onKeyDown: function (e) {
                  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); startRenameTab(tab) }
                },
              }, '✎') : null,
            )
          }),
        ),
        h('div', { style: S.listHead },
          // Left group: three-state select-all + selection count (not a button).
          h('div', { style: S.selGroup },
            showSelection
              ? h('label', { style: S.selAll, title: t('selectAll') },
                h('input', {
                  type: 'checkbox', ref: selAllRef, style: S.selAllBox,
                  checked: selectAllChecked,
                  'data-tb-nodrag': '1',
                  onChange: function (e) { toggleSelectAll(e.target.checked) },
                }),
                h('span', {}, t('selectAll')),
              )
              : null,
            showSelection
              ? h('span', { style: S.selCount }, fmtText(t('selected'), 'n', selectionCount))
              : null,
          ),
          // Right group: up to 3 buttons (primary first), rest in "..." menu.
          h('div', { style: S.btnGroup },
            inlineButtons.map(function (b) {
              // Edit is a single-row operation: enabled only at exactly 1.
              var disabled = b.key === 'edit' ? selectionCount !== 1 : (b.needSel && selectionCount === 0)
              var baseStyle = b.primary ? S.btnPrimary : S.btn
              return h('button', {
                key: b.key,
                type: 'button', disabled: disabled,
                className: disabled ? 'tb-disabled' : '',
                style: disabled ? Object.assign({}, baseStyle, S.btnDisabled) : baseStyle,
                onClick: function () { if (!disabled) b.run() },
              }, b.label)
            }),
            overflowButtons.length
              ? h('div', { className: 'tb-morewrap' },
                h('button', {
                  type: 'button', style: Object.assign({}, S.btn, { padding: '3px 8px', fontSize: '12px' }),
                  title: t('more'),
                  onClick: function () { setMoreOpen(function (v) { return !v }) },
                }, '⋯'),
                h('div', { className: 'tb-morepop' + (moreOpen ? ' tb-open' : '') },
                  overflowButtons.map(function (b) {
                    var disabled = b.key === 'edit' ? selectionCount !== 1 : (b.needSel && selectionCount === 0)
                    return h('button', {
                      key: b.key,
                      type: 'button', disabled: disabled,
                      style: Object.assign({}, S.btn, { padding: '4px 8px', fontSize: '11px', textAlign: 'left' }),
                      onClick: function () { if (!disabled) { setMoreOpen(false); b.run() } },
                    }, b.label)
                  }),
                ),
              )
              : null,
          ),
        ),
        error ? h('div', { style: S.hint }, error) : null,
        h('div', { style: S.list }, renderGroups()),
        archiveJob
          ? h('div', { style: S.dialogMask, className: 'tb-archive-dialog' },
            h('div', { style: S.dialog },
              h('div', { style: S.dialogTitle }, t('archiveConfirmTitle')),
              h('div', { style: S.dialogBody }, fmtText(t('archiveConfirmBody'), 'n', archiveJob.targets.length)),
              archiveJob.phase === 'confirm'
                ? h('div', { style: S.dialogBtns },
                  h('button', {
                    type: 'button', style: S.btn,
                    onClick: function () { setArchiveJob(null) },
                  }, t('cancel')),
                  h('button', {
                    type: 'button', style: S.btnPrimary,
                    onClick: function () { runArchive(archiveJob) },
                  }, t('confirm')),
                )
                : h('div', { style: S.archiveProgress },
                  h('div', { style: S.archiveBarTrack },
                    h('div', {
                      style: Object.assign({}, S.archiveBarFill, {
                        width: (archiveJob.targets.length
                          ? Math.round((archiveJob.done / archiveJob.targets.length) * 100)
                          : 0) + '%',
                      }),
                    }),
                  ),
                  h('div', { style: S.archiveProgressText },
                    archiveJob.phase === 'done' ? t('archiveDone').replace('{n}', String(archiveJob.done)) : t('archiving'),
                    ' (' + archiveJob.done + '/' + archiveJob.targets.length + ')',
                  ),
                ),
            ),
          )
          : null,
        // Batch-stop confirmation + progress (progress tab only).
        stopJob
          ? h('div', { style: S.dialogMask, className: 'tb-stop-dialog' },
            h('div', { style: S.dialog },
              h('div', { style: S.dialogTitle }, t('stopConfirmTitle')),
              stopJob.phase === 'confirm'
                ? h('div', {},
                  h('div', { style: S.dialogBody }, fmtText(t('stopConfirmBody'), 'n', stopJob.targets.length)),
                  h('div', { style: S.dialogBtns },
                    h('button', {
                      type: 'button', style: S.btn,
                      onClick: function () { setStopJob(null) },
                    }, t('cancel')),
                    h('button', {
                      type: 'button', style: S.btnWarn,
                      onClick: function () { runStop(stopJob) },
                    }, t('stopConfirmBtn')),
                  ),
                )
                : h('div', { style: S.archiveProgress },
                  h('div', { style: S.archiveBarTrack },
                    h('div', {
                      style: Object.assign({}, S.stopBarFill, {
                        width: (stopJob.targets.length
                          ? Math.round((stopJob.done / stopJob.targets.length) * 100)
                          : 0) + '%',
                      }),
                    }),
                  ),
                  h('div', { style: S.archiveProgressText },
                    t('stopping'),
                    ' (' + stopJob.done + '/' + stopJob.targets.length + ')',
                  ),
                ),
            ),
          )
          : null,
        // Batch-unfavorite confirmation + progress (favorites tab only).
        favJob
          ? h('div', { style: S.dialogMask, className: 'tb-fav-dialog' },
            h('div', { style: S.dialog },
              h('div', { style: S.dialogTitle }, t('unfavConfirmTitle')),
              favJob.phase === 'confirm'
                ? h('div', {},
                  h('div', { style: S.dialogBody }, fmtText(t('unfavConfirmBody'), 'n', favJob.targets.length)),
                  h('div', { style: S.dialogBtns },
                    h('button', {
                      type: 'button', style: S.btn,
                      onClick: function () { setFavJob(null) },
                    }, t('cancel')),
                    h('button', {
                      type: 'button', style: Object.assign({}, S.btnPrimary, {
                        background: 'var(--dsw-alias-state-warn-primary, #e8890c)',
                        borderColor: 'var(--dsw-alias-state-warn-primary, #e8890c)',
                      }),
                      onClick: function () { runUnfav(favJob) },
                    }, t('unfavConfirmBtn')),
                  ),
                )
                : h('div', { style: S.archiveProgress },
                  h('div', { style: S.archiveBarTrack },
                    h('div', {
                      style: Object.assign({}, S.favBarFill, {
                        width: (favJob.targets.length
                          ? Math.round((favJob.done / favJob.targets.length) * 100)
                          : 0) + '%',
                      }),
                    }),
                  ),
                  h('div', { style: S.archiveProgressText },
                    favJob.phase === 'done'
                      ? fmtText(t('unfavDone'), 'n', favJob.done)
                      : t('unfavRunning'),
                    ' ' + fmtText(t('unfavProgress'), 'done', favJob.done).replace('{total}', String(favJob.targets.length)),
                  ),
                ),
            ),
          )
          : null,
        toast
          ? h('div', { style: S.overlay },
            h('span', {}, toast),
            undoRef.current
              ? h('button', {
                type: 'button',
                style: S.toastUndo,
                onClick: function () {
                  if (undoRef.current) restorePrefs(undoRef.current)
                  undoRef.current = null
                  setToast(null)
                },
              }, t('undo'))
              : null,
          )
          : null,
        // Single-session edit dialog: title input + status radios.
        editJob
          ? h('div', { style: S.dialogMask, className: 'tb-edit-dialog' },
            h('div', { style: S.dialog },
              h('div', { style: S.dialogTitle }, t('editSession')),
              h('label', { style: S.dialogLabel, htmlFor: 'tb-edit-title' }, t('editTitle')),
              h('input', {
                id: 'tb-edit-title', style: S.dialogInput, type: 'text', value: editJob.title,
                onChange: function (e) { setEditJob(function (j) { return j ? Object.assign({}, j, { title: e.target.value }) : j }) },
                onKeyDown: function (e) { if (e.key === 'Enter') saveEdit() },
              }),
              h('span', { style: S.dialogLabel }, t('editStatus')),
              h('div', { style: S.dialogRadios },
                ['reply', 'progress', 'unread', 'read', 'done'].map(function (col) {
                  return h('label', { key: col, style: S.dialogRadio },
                    h('input', {
                      type: 'radio', name: 'tb-edit-col', value: col,
                      checked: editJob.col === col,
                      onChange: function () { setEditJob(function (j) { return j ? Object.assign({}, j, { col: col }) : j }) },
                    }),
                    t(col),
                  )
                }),
              ),
              h('div', { style: Object.assign({}, S.dialogBtns, { marginTop: '18px' }) },
                h('button', {
                  type: 'button', style: S.btn,
                  onClick: function () { setEditJob(null) },
                }, t('cancel')),
                h('button', {
                  type: 'button', style: S.btnPrimary,
                  onClick: saveEdit,
                }, t('save')),
              ),
            ),
          )
          : null,
        // Mixed-selection pin action dialog.
        pinJob
          ? h('div', { style: S.dialogMask, className: 'tb-pin-dialog' },
            h('div', { style: S.dialog },
              h('div', { style: S.dialogTitle }, t('pinOpTitle')),
              h('div', { style: S.dialogBody }, t('pinOpBody')),
              h('div', { style: S.dialogBtns },
                h('button', {
                  type: 'button', style: S.btn,
                  onClick: function () { setPinJob(null) },
                }, t('cancel')),
                h('button', {
                  type: 'button', style: S.btn,
                  onClick: function () { confirmPinAction(false) },
                }, t('batchUnpin')),
                h('button', {
                  type: 'button', style: S.btnPrimary,
                  onClick: function () { confirmPinAction(true) },
                }, t('batchPin')),
              ),
            ),
          )
          : null,
        ),
      )
    }

    return {
      inject: ['slots', 'locale', 'remote', 'sessions', 'workspaces', 'sidebarRight', 'sidebarRightTabs', 'layout', 'uiWorkspace', 'shortcuts'],
      apply(ctx) {
        try {
          console.log('[taskboard] apply START')
          var t = ctx.locale && typeof ctx.locale.bind === 'function'
            ? ctx.locale.bind(NS)
            : function (key) { return key }

          function getService(name) {
            if (ctx.get && typeof ctx.get === 'function') {
              try { return ctx.get(name) } catch (e) { return null }
            }
            return null
          }

          var face = {
            callRemote: function (method) {
              var args = Array.prototype.slice.call(arguments, 1)
              return callRemote.apply(null, [ctx].concat([method], args))
            },
            openSession: function (id) {
              var uiWorkspace = getService('uiWorkspace')
              if (uiWorkspace && typeof uiWorkspace.openSession === 'function') {
                uiWorkspace.openSession(id)
              }
            },
            archiveSession: function (id) {
              var uiWorkspace = getService('uiWorkspace')
              if (uiWorkspace && typeof uiWorkspace.archiveSession === 'function') {
                return uiWorkspace.archiveSession(id)
              }
              return Promise.resolve()
            },
            // Cancel a running turn on ANY session (not just the current one)
            // via the official ISession.cancel() API. This is the same mechanism
            // DSH's own stop button uses; the pending Queue is preserved.
            cancelSession: function (id) {
              var sessions = getService('sessions')
              if (!sessions || typeof sessions.binding !== 'function') return Promise.resolve(false)
              try {
                var binding = sessions.binding(id)
                var session = binding && binding.session
                if (!session || typeof session.cancel !== 'function') return Promise.resolve(false)
                return session.cancel().then(function (r) {
                  return !!(r && r.ok !== false)
                }).catch(function () { return false })
              } catch (_) {
                return Promise.resolve(false)
              }
            },
            // Rename a session through the official ISession.rename() API so the
            // change propagates everywhere DSH shows the title (workspace list,
            // session switcher, etc.), not just inside this board.
            renameSession: function (id, title) {
              var sessions = getService('sessions')
              // Prefer sessions.using() — it retains the binding for the
              // duration of the call, matching DSH's own rename path.
              if (sessions && typeof sessions.using === 'function') {
                return sessions.using(id, { source: 'workspaceOperation' }, function (reference) {
                  var s = reference && reference.binding && reference.binding.session
                  return s && typeof s.rename === 'function' ? s.rename(title) : Promise.resolve({ ok: false })
                }).then(function (r) { return !!(r && r.ok !== false) }).catch(function () { return false })
              }
              // Fallback to a direct binding lookup.
              if (!sessions || typeof sessions.binding !== 'function') return Promise.resolve(false)
              try {
                var binding = sessions.binding(id)
                var session = binding && binding.session
                if (!session || typeof session.rename !== 'function') return Promise.resolve(false)
                return session.rename(title).then(function (r) {
                  return !!(r && r.ok !== false)
                }).catch(function () { return false })
              } catch (_) {
                return Promise.resolve(false)
              }
            },
            getWorkspaces: function () {
              var ws = getService('workspaces')
              var snap = ws && ws.list && typeof ws.list.getSnapshot === 'function' ? ws.list.getSnapshot() : null
              return snap && Array.isArray(snap.items) ? snap.items : []
            },
            // Archived sessions still appear in the raw session list; the host
            // keeps their ids in the workspace snapshot's archivedSessionIds.
            // The board must exclude them (DSH's own browser does this too).
            getArchivedIds: function () {
              var ws = getService('workspaces')
              var snap = ws && ws.list && typeof ws.list.getSnapshot === 'function' ? ws.list.getSnapshot() : null
              var ids = snap && Array.isArray(snap.archivedSessionIds) ? snap.archivedSessionIds : []
              var set = new Set()
              for (var i = 0; i < ids.length; i += 1) set.add(String(ids[i]))
              return set
            },
            subscribeWorkspaces: function (cb) {
              var ws = getService('workspaces')
              if (!ws || !ws.list || typeof ws.list.subscribe !== 'function') return undefined
              return ws.list.subscribe(cb)
            },
            refreshSessions: function () {
              var sessions = getService('sessions')
              if (sessions && typeof sessions.refresh === 'function') sessions.refresh()
            },
            startSession: function () {
              var uiWorkspace = getService('uiWorkspace')
              if (uiWorkspace && typeof uiWorkspace.startSession === 'function') uiWorkspace.startSession()
            },
            // Open the board as a right-Sidebar tab. The main area keeps its
            // conversation. If a global main panel is active, go back to the
            // conversation first so the sidebar has a mounted session.
            openBoard: function (targetSession) {
              if (posStore.get() === 'main') {
                var layoutMain = getService('layout')
                if (layoutMain && typeof layoutMain.selectPanel === 'function') {
                  try { layoutMain.selectPanel(PANEL_ID) } catch (_) {}
                }
                return
              }
              var sidebarRight = getService('sidebarRight')
              if (!sidebarRight || typeof sidebarRight.openTab !== 'function') return
              var layout = getService('layout')
              var tries = 0
              function mountedSession() {
                try {
                  return sidebarRight.mounted && typeof sidebarRight.mounted.getSnapshot === 'function'
                    ? sidebarRight.mounted.getSnapshot()
                    : undefined
                } catch (_) { return undefined }
              }
              function boardTabPresent(sessionId) {
                try {
                  if (typeof sidebarRight.tabsIn === 'function' && sessionId !== undefined) {
                    return sidebarRight.tabsIn(sessionId).some(function (tab) { return tab && tab.kind === TAB_KIND })
                  }
                  if (sidebarRight.openTabs && typeof sidebarRight.openTabs.getSnapshot === 'function') {
                    var list = sidebarRight.openTabs.getSnapshot()
                    return Array.isArray(list) && list.some(function (tab) { return tab && tab.kind === TAB_KIND })
                  }
                  return true
                } catch (_) { return true }
              }
              function attempt() {
                var mounted = mountedSession()
                // Only bail when the screen has definitively moved to a
                // *different* settled session. While a brand-new session's
                // store is still being minted, mounted can briefly be
                // undefined — keep retrying instead of giving up.
                if (targetSession !== undefined && mounted !== undefined && mounted !== targetSession) return
                var sessionId = targetSession !== undefined ? targetSession : mounted
                if (sessionId === undefined) {
                  // No session surface is mounted. Clicking the left-sidebar
                  // entry selects our null-rendering bridge panel, which makes
                  // the host report no on-screen session — without this handoff
                  // the main area stays blank forever. Send the main area back
                  // to the conversation so a session surface (and its sidebar
                  // store) can mount, then retry.
                  if (layout && typeof layout.selectPanel === 'function') {
                    try { layout.selectPanel(null) } catch (_) {}
                  }
                  if (++tries < 20) setTimeout(attempt, 100)
                  return
                }
                try {
                  // openTab() is idempotent for an already-open docked tab and
                  // always re-expands the column (host stores.ts: openContent
                  // -> planSetExpanded(true)). This is the reliable way to make
                  // the board stick across switches. Do NOT follow it with a
                  // blind toggleExpanded(): a stale surface would collapse the
                  // column we just opened.
                  sidebarRight.openTab(TAB_KIND)
                  boardOpen.set(true)
                } catch (e) {
                  // require() throws until the target session's store is minted
                  // and adopted. Clear a global main panel so a session can mount.
                  if (layout && typeof layout.selectPanel === 'function') {
                    try { layout.selectPanel(null) } catch (_) {}
                  }
                  if (++tries < 20) setTimeout(attempt, 100)
                  return
                }
                // Retry while the board tab is genuinely absent (store not
                // adopted yet) OR the column is still collapsed. A revealed
                // floating tab, or a not-yet-committed open, can leave us
                // collapsed; keep asserting until the board really sticks.
                var expanded = false
                try { expanded = typeof sidebarRight.isExpanded === 'function' ? sidebarRight.isExpanded() : false } catch (_) {}
                if ((!boardTabPresent(sessionId) || !expanded) && ++tries < 20) setTimeout(attempt, 100)
              }
              attempt()
            },
            // Open the board in the right sidebar. If the board is currently
            // the active main panel, return the main area to the conversation
            // first so a session surface (and its right-sidebar store) mounts.
            openSideBoard: function () {
              posStore.set('side')
              var layout = getService('layout')
              if (layout && typeof layout.selectPanel === 'function') {
                try { layout.selectPanel(null) } catch (_) {}
              }
              face.openBoard()
            },
            // Switch the board between the main panel and the right sidebar.
            setPosition: function (target) {
              if (target !== 'main' && target !== 'side') return
              var layout = getService('layout')
              posStore.set(target)
              if (target === 'main') {
                boardOpen.set(false)
                if (layout && typeof layout.selectPanel === 'function') {
                  try { layout.selectPanel(PANEL_ID) } catch (_) {}
                }
                return
              }
              // 'side': return to the conversation first so a session surface
              // (and its right-sidebar store) is mounted, then open the tab.
              if (layout && typeof layout.selectPanel === 'function') {
                try { layout.selectPanel(null) } catch (_) {}
              }
              setTimeout(function () { face.openBoard() }, 0)
            },
            // Ctrl/Cmd+Shift+D: toggle the board in the MAIN panel. This is
            // deterministic and does NOT consult the persisted position store —
            // otherwise using the right-sidebar shortcut (which saves 'side')
            // would silently turn Ctrl+Shift+D into a sidebar toggle too.
            toggleBoard: function () {
              var layout = getService('layout')
              if (layout && typeof layout.selectPanel === 'function') {
                var activePanelId = null
                try {
                  if (layout.panelInfo && typeof layout.panelInfo.getSnapshot === 'function') {
                    activePanelId = layout.panelInfo.getSnapshot().activePanelId
                  }
                } catch (_) {}
                try {
                  layout.selectPanel(activePanelId === PANEL_ID ? null : PANEL_ID)
                } catch (_) {}
                return
              }
              // Fallback when the layout service is unavailable: toggle the
              // right-sidebar board instead.
              var sidebarRight = getService('sidebarRight')
              if (!sidebarRight || typeof sidebarRight.openTab !== 'function') {
                boardOpen.set(!boardOpen.get())
                return
              }
              var activeTab = null
              var expanded = false
              try {
                if (typeof sidebarRight.active === 'function') activeTab = sidebarRight.active()
                if (typeof sidebarRight.isExpanded === 'function') expanded = sidebarRight.isExpanded()
              } catch (_) {}
              if (activeTab && activeTab.kind === TAB_KIND && expanded) {
                try { sidebarRight.toggleExpanded() } catch (_) {}
                boardOpen.set(false)
              } else {
                face.openBoard()
              }
            },
            t: t,
          }

          // Register locale dictionaries FIRST (best-effort).
          ctx.effect(function () {
            if (!ctx.locale || typeof ctx.locale.register !== 'function') return
            return ctx.locale.register(NS, { zh: zh, en: en })
          }, 'dsh-taskboard: dictionaries')

          // Ctrl/Cmd+Shift+D toggles the session board. `primary` expands to Cmd
          // on macOS and Ctrl elsewhere. Note: shortcuts.register() validates
          // every declared profile and THROWS if any binding is rejected. A
          // primary+shift combo is disallowed on `web:linux` (isWebBindingAllowed
          // only permits a small allowlist there), so — like DSH's own
          // ui-layout command — we deliberately omit web:linux. Also wrap the
          // whole thing in try/catch: a registration failure must never abort
          // apply() and take down the sidebar entry / other slots below.
          ctx.effect(function () {
            if (!ctx.shortcuts || typeof ctx.shortcuts.register !== 'function') return undefined
            try {
              var binding = { code: 'KeyD', modifiers: ['primary', 'shift'] }
              return ctx.shortcuts.register({
                id: 'taskboard.toggle',
                label: function () { return t('shortcutToggle') },
                aliases: ['taskboard', 'session board', 'dashboard'],
                defaults: {
                  'desktop:macos': binding,
                  'desktop:windows': binding,
                  'desktop:linux': binding,
                  'web:macos': binding,
                  'web:windows': binding,
                },
                regions: ['page', 'editable', 'terminal'],
                modals: [],
                resolve: function () {
                  return { status: 'handled', run: function () { face.toggleBoard() } }
                },
              })
            } catch (e) {
              console.warn('[taskboard] shortcut registration skipped:', e && e.message ? e.message : e)
              return undefined
            }
          }, 'dsh-taskboard: toggle shortcut')

          // Ctrl/Cmd+Alt+D opens the board in the right sidebar. primary+alt
          // is an allowed Web binding on windows/macos; web:linux is omitted
          // (its allowlist rejects primary+alt), exactly like taskboard.toggle.
          ctx.effect(function () {
            if (!ctx.shortcuts || typeof ctx.shortcuts.register !== 'function') return undefined
            try {
              var sideBinding = { code: 'KeyD', modifiers: ['primary', 'alt'] }
              return ctx.shortcuts.register({
                id: 'taskboard.openSide',
                label: function () { return t('shortcutOpenSide') },
                aliases: ['taskboard side', 'session board right sidebar'],
                defaults: {
                  'desktop:macos': sideBinding,
                  'desktop:windows': sideBinding,
                  'desktop:linux': sideBinding,
                  'web:macos': sideBinding,
                  'web:windows': sideBinding,
                },
                regions: ['page', 'editable', 'terminal'],
                modals: [],
                resolve: function () {
                  return { status: 'handled', run: function () { face.openSideBoard() } }
                },
              })
            } catch (e) {
              console.warn('[taskboard] side shortcut registration skipped:', e && e.message ? e.message : e)
              return undefined
            }
          }, 'dsh-taskboard: open-side shortcut')

          // Left-sidebar entry, grouped with the other panel entries (team /
          // automation tasks / session sync). `sidebar.panellist` entries are
          // ordered by `order`; order 7 sits right below session sync (order 6).
          // The label is "会话看板" via the locale dictionary.
          try {
            ctx.slots.inject('sidebar.panellist', function () {
              var d = ctx.slots.register({
                name: 'sidebar.panellist',
                id: PANEL_ID,
                order: 7,
                label: function () { return t('panel') },
                locale: NS,
              }, BoardPanelIcon)
              return typeof d === 'function' ? d : function () {}
            })
          } catch (e) {
            console.error('[taskboard] sidebar.panellist registration failed', e)
          }

          // Clicking the sidebar.panellist row makes the shell select the
          // matching main panel: v8 renders the full board there.
          try {
            ctx.slots.inject('main', function () {
              var d = ctx.slots.register({
                name: 'main',
                key: PANEL_ID,
                locale: NS,
                inject: function () { return Object.assign({}, face, { mode: 'main' }) },
              }, BoardPage)
              return typeof d === 'function' ? d : function () {}
            })
          } catch (e) {
            console.error('[taskboard] main panel registration failed', e)
          }

          // Right-Sidebar tab: two-stage registration. These are best-effort
          // and MUST NOT block the sidebar entry above (no session context is
          // needed to declare a slot entry).
          try {
            ctx.effect(function () {
              var reg = getService('sidebarRightTabs')
              if (!reg || typeof reg.register !== 'function') return undefined
              return reg.register({
                id: TAB_ID,
                kind: TAB_KIND,
                keepMounted: true,
                title: function () { return t('panel') },
              })
            }, 'dsh-taskboard: sidebar tab type')

            ctx.slots.inject('sidebar.right.pane.tab', function () {
              var d = ctx.slots.register({
                name: 'sidebar.right.pane.tab',
                key: TAB_ID,
                locale: NS,
                inject: function () { return Object.assign({}, face, { mode: 'side' }) },
              }, BoardPage)
              return typeof d === 'function' ? d : function () {}
            })

          } catch (e) {
            console.error('[taskboard] sidebar tab registration failed', e)
          }

          // Keep both entry icons in sync if the board tab is closed via the
          // right-Sidebar's own ✕ rather than one of our icons.
          ctx.effect(function () {
            var sr = getService('sidebarRight')
            var inv = sr && sr.openTabs
            if (!inv || typeof inv.subscribe !== 'function') return undefined
            return inv.subscribe(function () {
              // During a session switch the tab inventory is briefly empty
              // before the new session's store is adopted. Clearing boardOpen
              // then makes both entry icons look collapsed for a moment.
              // Only clear once a session is actually on screen and genuinely
              // has no board tab.
              var sessionId
              try {
                sessionId = sr.mounted && typeof sr.mounted.getSnapshot === 'function'
                  ? sr.mounted.getSnapshot() : undefined
              } catch (_) { sessionId = undefined }
              if (sessionId === undefined) return
              var list = typeof inv.getSnapshot === 'function' ? inv.getSnapshot() : []
              var present = Array.isArray(list) && list.some(function (tab) { return tab && tab.kind === TAB_KIND })
              if (!present) {
                // In main-panel mode the board lives outside the sidebar;
                // clearing boardOpen there would make the entry look collapsed.
                var layoutNow = getService('layout')
                var activeNow = null
                try {
                  if (layoutNow && layoutNow.panelInfo && typeof layoutNow.panelInfo.getSnapshot === 'function') {
                    activeNow = layoutNow.panelInfo.getSnapshot().activePanelId
                  }
                } catch (_) {}
                if (activeNow !== PANEL_ID) boardOpen.set(false)
              }
            })
          }, 'dsh-taskboard: open-state sync')

          ctx.effect(function () {
            if (!ctx.remote || typeof ctx.remote.$mount !== 'function') return
            var contribution = createTaskboardContribution()
            var mounted
            try {
              mounted = ctx.remote.$mount(contribution)
            } catch (e) {
              return
            }
            if (mounted && typeof mounted.then === 'function') {
              return mounted.then(function (dispose) {
                return function () { if (typeof dispose === 'function') void dispose() }
              })
            }
            return typeof mounted === 'function' ? mounted : undefined
          }, 'dsh-taskboard: remote')
          console.log('[taskboard] apply OK (footer + sidebar tab registered)')
        } catch (e) {
          console.error('[taskboard] apply FAILED', (e && e.stack) || e)
          throw e
        }
      },
    }
  },
})
