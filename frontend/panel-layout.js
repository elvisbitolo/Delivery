/* ==========================================================================
   CodeSync Panel Layout — collapse sections, hide dock tabs, persist widths
   ========================================================================== */

const CodeSyncLayout = (() => {
  const STORAGE_KEY = 'codesync_panel_layout';

  const DEFAULT = {
    hiddenDockPanels: [],
    sidebarWidth: null,
    previewWidth: null,
    collapsedPanes: []
  };

  function load() {
    try {
      return { ...DEFAULT, ...JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') };
    } catch {
      return { ...DEFAULT };
    }
  }

  function save(partial) {
    const next = { ...load(), ...partial };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    return next;
  }

  function applyDockVisibility() {
    const { hiddenDockPanels } = load();
    document.querySelectorAll('.dock-tab').forEach(tab => {
      const panel = tab.getAttribute('data-panel');
      if (hiddenDockPanels.includes(panel)) {
        tab.classList.add('dock-tab-hidden');
      } else {
        tab.classList.remove('dock-tab-hidden');
      }
    });
  }

  function toggleDockPanel(panelName) {
    const state = load();
    const hidden = state.hiddenDockPanels.slice();
    const idx = hidden.indexOf(panelName);
    if (idx >= 0) hidden.splice(idx, 1);
    else hidden.push(panelName);
    save({ hiddenDockPanels: hidden });
    applyDockVisibility();

    const tab = document.querySelector(`.dock-tab[data-panel="${panelName}"]`);
    if (tab && tab.classList.contains('active') && hidden.includes(panelName)) {
      document.querySelector('.dock-tab:not(.dock-tab-hidden)')?.click();
    }
    renderLayoutSettings();
  }

  function collapseSidebarPane(collapse) {
    const pane = document.getElementById('sidebarPane');
    const container = document.querySelector('.workspace-container');
    if (!pane || !container) return;

    if (collapse) {
      pane.classList.add('sidebar-collapsed');
      container.style.gridTemplateColumns = `${varGet('--utility-dock-width')} 0px 1fr var(--preview-col, 1fr)`;
    } else {
      pane.classList.remove('sidebar-collapsed');
      const w = load().sidebarWidth || varGet('--sidebar-width') || '280px';
      container.style.gridTemplateColumns = `${varGet('--utility-dock-width')} ${w} 1.2fr 1fr`;
    }
    if (window.editor) window.editor.layout();
  }

  function collapsePreviewPane(collapse) {
    const preview = document.getElementById('previewWorkspace');
    const container = document.querySelector('.workspace-container');
    if (!preview || !container) return;

    if (collapse) {
      preview.classList.add('preview-collapsed');
      const sw = load().sidebarWidth || '280px';
      container.style.gridTemplateColumns = `56px ${document.getElementById('sidebarPane')?.classList.contains('sidebar-collapsed') ? '0px' : sw} 1fr 0px`;
    } else {
      preview.classList.remove('preview-collapsed');
      const sw = load().sidebarWidth || '280px';
      container.style.gridTemplateColumns = `56px ${document.getElementById('sidebarPane')?.classList.contains('sidebar-collapsed') ? '0px' : sw} 1.2fr 1fr`;
    }
    if (window.editor) window.editor.layout();
  }

  function varGet(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  function renderLayoutSettings() {
    const host = document.getElementById('layoutPanelToggles');
    if (!host) return;
    const state = load();
    const panels = [
      { id: 'explorer', label: 'Files' },
      { id: 'collaborators', label: 'People' },
      { id: 'webrtc', label: 'Video' },
      { id: 'git', label: 'Deploy' },
      { id: 'chat', label: 'Chat' },
      { id: 'extensions', label: 'Extensions' },
      { id: 'settings', label: 'Settings' }
    ];

    host.innerHTML = '';
    panels.forEach(p => {
      const visible = !state.hiddenDockPanels.includes(p.id);
      const row = document.createElement('label');
      row.className = 'layout-toggle-row';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = visible;
      const span = document.createElement('span');
      span.textContent = p.label;
      row.appendChild(cb);
      row.appendChild(span);
      cb.addEventListener('change', () => {
        let hidden = load().hiddenDockPanels.slice();
        if (cb.checked) hidden = hidden.filter(x => x !== p.id);
        else if (!hidden.includes(p.id)) hidden.push(p.id);
        save({ hiddenDockPanels: hidden });
        applyDockVisibility();
        renderLayoutSettings();
      });
      host.appendChild(row);
    });
  }

  function init() {
    applyDockVisibility();
    renderLayoutSettings();

    document.getElementById('btnCollapseSidebar')?.addEventListener('click', () => {
      const pane = document.getElementById('sidebarPane');
      const collapsed = pane?.classList.toggle('sidebar-collapsed');
      collapseSidebarPane(collapsed);
    });

    document.getElementById('btnCollapsePreview')?.addEventListener('click', () => {
      const preview = document.getElementById('previewWorkspace');
      const collapsed = preview?.classList.toggle('preview-collapsed');
      collapsePreviewPane(collapsed);
    });

    document.querySelectorAll('.pane-collapse-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const paneId = btn.getAttribute('data-pane');
        const content = document.getElementById(paneId);
        if (content) {
          content.classList.toggle('pane-body-collapsed');
          btn.querySelector('i')?.setAttribute('data-lucide',
            content.classList.contains('pane-body-collapsed') ? 'chevron-down' : 'chevron-up');
          lucide.createIcons();
        }
      });
    });
  }

  return {
    init,
    load,
    save,
    toggleDockPanel,
    collapseSidebarPane,
    collapsePreviewPane,
    applyDockVisibility,
    renderLayoutSettings
  };
})();
