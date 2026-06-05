/* ==========================================================================
   CodeSync Deploy Hub — GitHub, Vercel, Render
   ========================================================================== */

const CodeSyncDeploy = (() => {
  const STORAGE = {
    ghToken: 'codesync_git_token',
    ghRepo: 'codesync_git_repo',
    ghBranch: 'codesync_git_branch',
    vercelToken: 'codesync_vercel_token',
    vercelProject: 'codesync_vercel_project',
    renderKey: 'codesync_render_api_key',
    renderService: 'codesync_render_service',
    includeConfigs: 'codesync_include_deploy_configs'
  };

  function getWorkspaceFiles() {
    const cache = window.CodeSyncCollab?.getFilesCache?.() || {};
    return Object.values(cache)
      .filter(f => !f.isDir)
      .map(f => ({ path: f.path, content: f.content || '' }));
  }

  function getStagedPaths() {
    const checked = Array.from(document.querySelectorAll('#gitFilesList input[type=checkbox]:checked'));
    return checked.map(el => el.getAttribute('data-path'));
  }

  function filesToPush() {
    const all = getWorkspaceFiles();
    const staged = getStagedPaths();
    return staged.length ? all.filter(f => staged.includes(f.path)) : all;
  }

  function loadSettings() {
    const ghToken = document.getElementById('gitToken');
    const ghRepo = document.getElementById('gitRepo');
    const ghBranch = document.getElementById('gitBranch');
    const vercelToken = document.getElementById('vercelToken');
    const vercelProject = document.getElementById('vercelProject');
    const renderKey = document.getElementById('renderApiKey');
    const renderService = document.getElementById('renderServiceName');
    const includeConfigs = document.getElementById('includeDeployConfigs');

    if (ghToken) ghToken.value = localStorage.getItem(STORAGE.ghToken) || '';
    if (ghRepo) ghRepo.value = localStorage.getItem(STORAGE.ghRepo) || '';
    if (ghBranch) ghBranch.value = localStorage.getItem(STORAGE.ghBranch) || 'main';
    if (vercelToken) vercelToken.value = localStorage.getItem(STORAGE.vercelToken) || '';
    if (vercelProject) vercelProject.value = localStorage.getItem(STORAGE.vercelProject) || '';
    if (renderKey) renderKey.value = localStorage.getItem(STORAGE.renderKey) || '';
    if (renderService) renderService.value = localStorage.getItem(STORAGE.renderService) || '';
    if (includeConfigs) {
      includeConfigs.checked = localStorage.getItem(STORAGE.includeConfigs) !== 'false';
    }
  }

  function saveSettings() {
    const map = [
      ['gitToken', STORAGE.ghToken],
      ['gitRepo', STORAGE.ghRepo],
      ['gitBranch', STORAGE.ghBranch],
      ['vercelToken', STORAGE.vercelToken],
      ['vercelProject', STORAGE.vercelProject],
      ['renderApiKey', STORAGE.renderKey],
      ['renderServiceName', STORAGE.renderService]
    ];
    map.forEach(([id, key]) => {
      const el = document.getElementById(id);
      if (el) localStorage.setItem(key, el.value.trim());
    });
    const inc = document.getElementById('includeDeployConfigs');
    if (inc) localStorage.setItem(STORAGE.includeConfigs, inc.checked ? 'true' : 'false');
  }

  function getCredentials() {
    saveSettings();
    return {
      githubToken: document.getElementById('gitToken')?.value.trim(),
      repo: document.getElementById('gitRepo')?.value.trim(),
      branch: document.getElementById('gitBranch')?.value.trim() || 'main',
      message: document.getElementById('gitCommitMessage')?.value.trim(),
      vercelToken: document.getElementById('vercelToken')?.value.trim(),
      vercelProject: document.getElementById('vercelProject')?.value.trim(),
      renderApiKey: document.getElementById('renderApiKey')?.value.trim(),
      renderServiceName: document.getElementById('renderServiceName')?.value.trim(),
      includeDeployConfigs: document.getElementById('includeDeployConfigs')?.checked !== false
    };
  }

  function setDeployStatus(html, type = 'info') {
    const el = document.getElementById('deployStatus');
    if (!el) return;
    el.className = `deploy-status deploy-status-${type}`;
    el.innerHTML = html;
  }

  function appendDeployLog(line, level = 'info') {
    const log = document.getElementById('deployLog');
    if (!log) return;
    const row = document.createElement('div');
    row.className = `deploy-log-line ${level}`;
    row.textContent = `[${new Date().toLocaleTimeString()}] ${line}`;
    log.appendChild(row);
    log.scrollTop = log.scrollHeight;
  }

  async function verifyGitHub() {
    const { githubToken, repo } = getCredentials();
    if (!githubToken) {
      showToast('Enter a GitHub token first.', 'error');
      return;
    }
    setDeployStatus('Verifying GitHub…', 'info');
    try {
      const res = await fetch('/api/github/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: githubToken, repo: repo || undefined })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Verification failed');

      let html = `<strong>GitHub OK</strong> — signed in as <code>${data.user.login}</code>`;
      if (data.repo) {
        html += `<br>Repo <a href="${data.repo.htmlUrl}" target="_blank" rel="noopener">${data.repo.fullName}</a> (id ${data.repo.id})`;
        if (!document.getElementById('vercelProject')?.value) {
          document.getElementById('vercelProject').value = data.repo.fullName.split('/')[1];
        }
        if (!document.getElementById('renderServiceName')?.value) {
          document.getElementById('renderServiceName').value = `codesync-${data.repo.fullName.split('/')[1]}`.slice(0, 48);
        }
      }
      setDeployStatus(html, 'success');
      showToast('GitHub connection verified.', 'success');
    } catch (e) {
      setDeployStatus(escapeHtml(e.message), 'error');
      showToast(e.message, 'error');
    }
  }

  async function loadGitHubRepos() {
    const { githubToken } = getCredentials();
    if (!githubToken) {
      showToast('Enter a GitHub token.', 'error');
      return;
    }
    const select = document.getElementById('gitRepoSelect');
    if (!select) return;
    select.innerHTML = '<option value="">Loading…</option>';
    try {
      const res = await fetch('/api/github/repos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: githubToken })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load repos');

      select.innerHTML = '<option value="">— Select repository —</option>';
      data.repos.forEach(r => {
        const opt = document.createElement('option');
        opt.value = r.fullName;
        opt.textContent = `${r.fullName} (${r.defaultBranch})`;
        select.appendChild(opt);
      });
      select.classList.remove('hidden');
      showToast(`Loaded ${data.repos.length} repositories.`, 'success');
    } catch (e) {
      select.innerHTML = '';
      showToast(e.message, 'error');
    }
  }

  async function previewConfigs() {
    const files = getWorkspaceFiles();
    try {
      const res = await fetch('/api/deploy/preview-configs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ files })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      const pre = document.getElementById('deployConfigPreview');
      if (pre) {
        pre.classList.remove('hidden');
        pre.textContent =
          '--- vercel.json ---\n' +
          JSON.stringify(data.vercelJson, null, 2) +
          '\n\n--- render.yaml ---\n' +
          data.renderYaml;
      }
      showToast('Deploy configs generated for your workspace.', 'success');
    } catch (e) {
      showToast(e.message, 'error');
    }
  }

  async function pushGitHub() {
    const creds = getCredentials();
    if (!creds.githubToken || !creds.repo || !creds.message) {
      showToast('GitHub token, repo, and commit message are required.', 'error');
      return;
    }

    CodeSyncCollab.flushAllPendingContent();
    const toPush = filesToPush();
    if (!toPush.length) {
      showToast('No files to push.', 'error');
      return;
    }

    appendDeployLog(`Pushing ${toPush.length} file(s) to ${creds.repo}…`);
    showToast('Pushing to GitHub…', 'info');

    try {
      const res = await fetch('/api/github/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: creds.githubToken,
          repo: creds.repo,
          branch: creds.branch,
          message: creds.message,
          files: toPush,
          includeDeployConfigs: creds.includeDeployConfigs
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Push failed');

      appendDeployLog(`GitHub: ${data.successCount}/${data.total} files pushed.`, 'success');
      showToast(`Pushed ${data.successCount}/${data.total} files to GitHub`, 'success');

      document.getElementById('gitCommitMessage').value = '';
      const baseline = Object.fromEntries(getWorkspaceFiles().map(f => [f.path, f.content]));
      localStorage.setItem('codesync_git_baseline', JSON.stringify(baseline));
      if (typeof updateGitChangesList === 'function') updateGitChangesList();

      setDeployStatus(
        `<strong>GitHub push complete</strong> — ${data.successCount} file(s) on <code>${creds.branch}</code>.` +
        (creds.includeDeployConfigs ? ' Included <code>vercel.json</code> and <code>render.yaml</code>.' : ''),
        'success'
      );
      return data;
    } catch (e) {
      appendDeployLog(`GitHub error: ${e.message}`, 'error');
      showToast(e.message, 'error');
      throw e;
    }
  }

  async function deployVercel() {
    const creds = getCredentials();
    if (!creds.vercelToken) {
      showToast('Enter a Vercel token (or set VERCEL_TOKEN on the server).', 'error');
      return;
    }
    if (!creds.repo) {
      showToast('Set a GitHub repo first — Vercel deploys from Git.', 'error');
      return;
    }

    appendDeployLog('Triggering Vercel deployment…');
    try {
      const res = await fetch('/api/vercel/deploy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: creds.vercelToken,
          repo: creds.repo,
          branch: creds.branch,
          projectName: creds.vercelProject || creds.repo.split('/')[1],
          githubToken: creds.githubToken
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Vercel deploy failed');

      const link = data.url
        ? `<a href="${data.url}" target="_blank" rel="noopener">${data.url}</a>`
        : 'Check Vercel dashboard';
      appendDeployLog(`Vercel deployment ${data.deploymentId || ''} started.`, 'success');
      setDeployStatus(`<strong>Vercel</strong> — ${link}`, 'success');
      showToast('Vercel deployment triggered.', 'success');
      return data;
    } catch (e) {
      appendDeployLog(`Vercel: ${e.message}`, 'error');
      showToast(e.message, 'error');
      throw e;
    }
  }

  async function deployRender() {
    const creds = getCredentials();
    if (!creds.renderApiKey) {
      showToast('Enter a Render API key (or set RENDER_API_KEY on the server).', 'error');
      return;
    }
    if (!creds.repo) {
      showToast('Set a GitHub repo first — Render deploys from Git.', 'error');
      return;
    }

    appendDeployLog('Triggering Render deploy…');
    try {
      const res = await fetch('/api/render/deploy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          apiKey: creds.renderApiKey,
          repo: creds.repo,
          branch: creds.branch,
          serviceName: creds.renderServiceName || `codesync-${creds.repo.split('/')[1]}`,
          runtime: 'node'
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Render deploy failed');

      appendDeployLog(`Render service ${data.serviceId} — deploy ${data.deployId}`, 'success');
      setDeployStatus(
        `<strong>Render</strong> — deploy started. <a href="https://dashboard.render.com" target="_blank" rel="noopener">Open dashboard</a>`,
        'success'
      );
      showToast('Render deploy triggered.', 'success');
      return data;
    } catch (e) {
      appendDeployLog(`Render: ${e.message}`, 'error');
      showToast(e.message, 'error');
      throw e;
    }
  }

  async function runFullPipeline() {
    const creds = getCredentials();
    if (!creds.githubToken || !creds.repo || !creds.message) {
      showToast('GitHub token, repo, and commit message required for pipeline.', 'error');
      return;
    }

    const log = document.getElementById('deployLog');
    if (log) log.innerHTML = '';
    appendDeployLog('Starting full deploy pipeline…');
    setDeployStatus('Running pipeline: GitHub → Vercel → Render…', 'info');

    CodeSyncCollab.flushAllPendingContent();
    const toPush = filesToPush();

    try {
      const res = await fetch('/api/deploy/pipeline', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          githubToken: creds.githubToken,
          repo: creds.repo,
          branch: creds.branch,
          message: creds.message,
          files: toPush,
          includeDeployConfigs: creds.includeDeployConfigs,
          vercelToken: creds.vercelToken,
          vercelProjectName: creds.vercelProject,
          renderApiKey: creds.renderApiKey,
          renderServiceName: creds.renderServiceName,
          deployVercel: !!creds.vercelToken,
          deployRender: !!creds.renderApiKey
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Pipeline failed');

      const gh = data.steps?.github;
      const vc = data.steps?.vercel;
      const rn = data.steps?.render;

      if (gh) appendDeployLog(`GitHub: ${gh.successCount}/${gh.total} files`, 'success');
      if (vc?.skipped) appendDeployLog(`Vercel: skipped (${vc.reason})`, 'info');
      else if (vc?.deploymentId) appendDeployLog(`Vercel: ${vc.url || vc.deploymentId}`, 'success');
      if (rn?.skipped) appendDeployLog(`Render: skipped (${rn.reason})`, 'info');
      else if (rn?.deployId) appendDeployLog(`Render: deploy ${rn.deployId}`, 'success');

      let html = '<strong>Pipeline complete</strong><ul style="margin:8px 0 0;padding-left:18px;">';
      if (gh) html += `<li>GitHub: ${gh.successCount} file(s)</li>`;
      if (vc && !vc.skipped) html += `<li>Vercel: ${vc.url ? `<a href="${vc.url}" target="_blank">${vc.url}</a>` : 'deploy started'}</li>`;
      if (rn && !rn.skipped) html += `<li>Render: <a href="https://dashboard.render.com" target="_blank">dashboard</a></li>`;
      html += '</ul>';
      setDeployStatus(html, 'success');
      showToast('Deploy pipeline finished.', 'success');

      document.getElementById('gitCommitMessage').value = '';
      localStorage.setItem('codesync_git_baseline', JSON.stringify(
        Object.fromEntries(getWorkspaceFiles().map(f => [f.path, f.content]))
      ));
      if (typeof updateGitChangesList === 'function') updateGitChangesList();
    } catch (e) {
      setDeployStatus(escapeHtml(e.message), 'error');
      showToast(e.message, 'error');
    }
  }

  function switchDeployTab(tabId) {
    document.querySelectorAll('.deploy-tab').forEach(t => {
      t.classList.toggle('active', t.getAttribute('data-deploy-tab') === tabId);
    });
    document.querySelectorAll('.deploy-panel').forEach(p => {
      p.classList.toggle('active', p.id === `deployPanel${tabId.charAt(0).toUpperCase() + tabId.slice(1)}`);
    });
  }

  function init() {
    loadSettings();

    document.querySelectorAll('.deploy-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        switchDeployTab(tab.getAttribute('data-deploy-tab'));
      });
    });

    document.getElementById('btnVerifyGitHub')?.addEventListener('click', verifyGitHub);
    document.getElementById('btnLoadRepos')?.addEventListener('click', loadGitHubRepos);
    document.getElementById('gitRepoSelect')?.addEventListener('change', (e) => {
      if (e.target.value) {
        document.getElementById('gitRepo').value = e.target.value;
        saveSettings();
      }
    });
    document.getElementById('btnPreviewDeployConfigs')?.addEventListener('click', previewConfigs);
    document.getElementById('btnGitPush')?.addEventListener('click', pushGitHub);
    document.getElementById('btnVercelDeploy')?.addEventListener('click', deployVercel);
    document.getElementById('btnRenderDeploy')?.addEventListener('click', deployRender);
    document.getElementById('btnDeployPipeline')?.addEventListener('click', runFullPipeline);

    document.getElementById('btnDeployHubHelp')?.addEventListener('click', () => {
      setDeployStatus(
        '1. Push to <strong>GitHub</strong> (connect repo in GitHub settings).<br>' +
        '2. Link the same repo in <strong>Vercel</strong> and <strong>Render</strong> dashboards, or use tokens here.<br>' +
        '3. Use <strong>Push & Deploy All</strong> for one-click pipeline.',
        'info'
      );
    });

    fetch('/api/integrations/status')
      .then(r => r.json())
      .then(data => {
        const badge = document.getElementById('deployHubBadge');
        if (badge && data.serverTokens?.vercel && data.serverTokens?.render) {
          badge.textContent = 'Server keys';
          badge.classList.remove('hidden');
        }
      })
      .catch(() => {});
  }

  return {
    init,
    pushGitHub,
    deployVercel,
    deployRender,
    runFullPipeline,
    verifyGitHub,
    loadSettings,
    saveSettings
  };
})();

