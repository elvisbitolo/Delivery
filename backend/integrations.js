const {
  injectDeployConfigs,
  generateVercelJson,
  generateRenderYaml
} = require('./lib/deploy-config');

const GH_HEADERS = (token) => ({
  Authorization: `Bearer ${token}`,
  Accept: 'application/vnd.github+json',
  'User-Agent': 'CodeSync-IDE',
  'X-GitHub-Api-Version': '2022-11-28'
});

async function ghFetch(url, token, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: { ...GH_HEADERS(token), ...options.headers }
  });
  const data = await res.json().catch(() => ({}));
  return { res, data };
}

async function pushFilesToGitHub({ token, repo, branch, message, files }) {
  const branchName = branch || 'main';
  let successCount = 0;
  const errors = [];
  const pushed = [];

  for (const file of files) {
    if (!file.path) continue;
    try {
      let sha = null;
      const checkUrl = `https://api.github.com/repos/${repo}/contents/${encodeURIComponent(file.path)}?ref=${encodeURIComponent(branchName)}`;
      const { res: checkRes, data: checkData } = await ghFetch(checkUrl, token);

      if (checkRes.ok) sha = checkData.sha;

      const putUrl = `https://api.github.com/repos/${repo}/contents/${encodeURIComponent(file.path)}`;
      const { res: putRes, data: putData } = await ghFetch(putUrl, token, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message,
          content: Buffer.from(file.content || '', 'utf8').toString('base64'),
          branch: branchName,
          ...(sha ? { sha } : {})
        })
      });

      if (putRes.ok) {
        successCount++;
        pushed.push(file.path);
      } else {
        errors.push({ path: file.path, error: putData.message || putRes.statusText });
      }
    } catch (e) {
      errors.push({ path: file.path, error: e.message });
    }
  }

  return { successCount, total: files.length, errors, pushed, branch: branchName };
}

function registerIntegrations(app) {
  /** Health + integration capabilities */
  app.get('/api/integrations/status', (req, res) => {
    res.json({
      github: true,
      vercel: true,
      render: true,
      serverTokens: {
        vercel: !!process.env.VERCEL_TOKEN,
        render: !!process.env.RENDER_API_KEY
      }
    });
  });

  /** Verify GitHub token and repo access */
  app.post('/api/github/verify', async (req, res) => {
    const { token, repo } = req.body || {};
    if (!token) return res.status(400).json({ error: 'token is required' });

    try {
      const { res: userRes, data: user } = await ghFetch('https://api.github.com/user', token);
      if (!userRes.ok) {
        return res.status(401).json({ error: user.message || 'Invalid GitHub token' });
      }

      let repoData = null;
      if (repo) {
        const { res: repoRes, data } = await ghFetch(`https://api.github.com/repos/${repo}`, token);
        if (!repoRes.ok) {
          return res.status(404).json({
            error: data.message || 'Repository not found or no access',
            user: { login: user.login, name: user.name }
          });
        }
        repoData = {
          fullName: data.full_name,
          id: data.id,
          defaultBranch: data.default_branch,
          htmlUrl: data.html_url,
          private: data.private
        };
      }

      res.json({
        ok: true,
        user: { login: user.login, name: user.name, avatar: user.avatar_url },
        repo: repoData
      });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  /** List repositories for authenticated user */
  app.post('/api/github/repos', async (req, res) => {
    const { token, perPage = 30 } = req.body || {};
    if (!token) return res.status(400).json({ error: 'token is required' });

    try {
      const { res: ghRes, data } = await ghFetch(
        `https://api.github.com/user/repos?per_page=${Math.min(perPage, 100)}&sort=updated`,
        token
      );
      if (!ghRes.ok) {
        return res.status(ghRes.status).json({ error: data.message || 'Failed to list repos' });
      }
      res.json({
        repos: data.map(r => ({
          fullName: r.full_name,
          id: r.id,
          defaultBranch: r.default_branch,
          htmlUrl: r.html_url,
          private: r.private
        }))
      });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  /** Preview generated deploy configs */
  app.post('/api/deploy/preview-configs', (req, res) => {
    const { files } = req.body || {};
    if (!Array.isArray(files)) {
      return res.status(400).json({ error: 'files[] is required' });
    }
    const repoUrl = req.body.repoUrl || '';
    res.json({
      vercelJson: generateVercelJson(files),
      renderYaml: generateRenderYaml(files, repoUrl)
    });
  });

  /** GitHub push (existing behavior + optional deploy configs) */
  app.post('/api/github/push', async (req, res) => {
    const { token, repo, branch, message, files, includeDeployConfigs } = req.body || {};

    if (!token || !repo || !message || !Array.isArray(files) || files.length === 0) {
      return res.status(400).json({ error: 'token, repo, message, and files[] are required' });
    }

    try {
      let toPush = files.map(f => ({ path: f.path, content: f.content || '' }));
      if (includeDeployConfigs) {
        toPush = injectDeployConfigs(toPush);
      }

      const result = await pushFilesToGitHub({
        token,
        repo,
        branch,
        message,
        files: toPush
      });

      res.json(result);
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  /** Full pipeline: GitHub push → Vercel deploy → Render deploy */
  app.post('/api/deploy/pipeline', async (req, res) => {
    const {
      githubToken,
      repo,
      branch,
      message,
      files,
      includeDeployConfigs = true,
      vercelToken,
      vercelProjectName,
      renderApiKey,
      renderServiceName,
      deployVercel = true,
      deployRender = true
    } = req.body || {};

    if (!githubToken || !repo || !message || !Array.isArray(files)) {
      return res.status(400).json({ error: 'githubToken, repo, message, files[] required' });
    }

    const steps = { github: null, vercel: null, render: null };

    try {
      let toPush = files.map(f => ({ path: f.path, content: f.content || '' }));
      if (includeDeployConfigs) {
        toPush = injectDeployConfigs(toPush);
      }

      steps.github = await pushFilesToGitHub({
        token: githubToken,
        repo,
        branch,
        message,
        files: toPush
      });

      if (steps.github.successCount === 0) {
        return res.status(400).json({ error: 'GitHub push failed', steps });
      }

      const branchName = steps.github.branch;
      const vToken = vercelToken || process.env.VERCEL_TOKEN;
      const rKey = renderApiKey || process.env.RENDER_API_KEY;

      if (deployVercel && vToken) {
        steps.vercel = await triggerVercelDeploy({
          token: vToken,
          repo,
          branch: branchName,
          projectName: vercelProjectName || repo.split('/')[1]
        });
      } else if (deployVercel) {
        steps.vercel = { skipped: true, reason: 'No Vercel token provided' };
      }

      if (deployRender && rKey) {
        steps.render = await triggerRenderDeploy({
          apiKey: rKey,
          repo,
          branch: branchName,
          serviceName: renderServiceName || `codesync-${repo.split('/')[1]}`.slice(0, 50)
        });
      } else if (deployRender) {
        steps.render = { skipped: true, reason: 'No Render API key provided' };
      }

      res.json({ ok: true, steps });
    } catch (e) {
      res.status(500).json({ error: e.message, steps });
    }
  });

  /** List Vercel projects */
  app.post('/api/vercel/projects', async (req, res) => {
    const token = req.body?.token || process.env.VERCEL_TOKEN;
    if (!token) return res.status(400).json({ error: 'Vercel token required' });

    try {
      const vercelRes = await fetch('https://api.vercel.com/v9/projects?limit=50', {
        headers: {
          Authorization: `Bearer ${token}`,
          'User-Agent': 'CodeSync-IDE'
        }
      });
      const data = await vercelRes.json().catch(() => ({}));
      if (!vercelRes.ok) {
        return res.status(vercelRes.status).json({ error: data.error?.message || data.message || 'Vercel API error' });
      }
      res.json({
        projects: (data.projects || []).map(p => ({
          id: p.id,
          name: p.name,
          framework: p.framework,
          link: p.link,
          latestDeployments: p.latestDeployments
        }))
      });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  /** Deploy to Vercel from connected GitHub repo */
  app.post('/api/vercel/deploy', async (req, res) => {
    const {
      token,
      repo,
      branch,
      projectName,
      githubToken
    } = req.body || {};

    const vToken = token || process.env.VERCEL_TOKEN;
    if (!vToken || !repo) {
      return res.status(400).json({ error: 'token and repo (owner/name) are required' });
    }

    try {
      const result = await triggerVercelDeploy({
        token: vToken,
        repo,
        branch: branch || 'main',
        projectName: projectName || repo.split('/')[1],
        githubToken: githubToken || req.body?.githubToken
      });
      res.json(result);
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  /** List Render services */
  app.post('/api/render/services', async (req, res) => {
    const apiKey = req.body?.apiKey || process.env.RENDER_API_KEY;
    if (!apiKey) return res.status(400).json({ error: 'Render API key required' });

    try {
      const renderRes = await fetch('https://api.render.com/v1/services?limit=50', {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
          'User-Agent': 'CodeSync-IDE'
        }
      });
      const data = await renderRes.json().catch(() => ({}));
      if (!renderRes.ok) {
        return res.status(renderRes.status).json({
          error: data.message || data.error || 'Render API error'
        });
      }
      const list = Array.isArray(data) ? data : (data || []);
      res.json({
        services: list.map(item => {
          const s = item.service || item;
          return {
            id: s.id,
            name: s.name,
            type: s.type,
            repo: s.repo,
            serviceDetailsUrl: s.serviceDetailsUrl
          };
        })
      });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  /** Create or trigger Render deploy from GitHub repo */
  app.post('/api/render/deploy', async (req, res) => {
    const {
      apiKey,
      repo,
      branch,
      serviceName,
      serviceId,
      runtime = 'node'
    } = req.body || {};

    const rKey = apiKey || process.env.RENDER_API_KEY;
    if (!rKey || !repo) {
      return res.status(400).json({ error: 'apiKey and repo (owner/name) are required' });
    }

    try {
      const result = await triggerRenderDeploy({
        apiKey: rKey,
        repo,
        branch: branch || 'main',
        serviceName: serviceName || `codesync-${repo.split('/')[1]}`.slice(0, 50),
        serviceId,
        runtime
      });
      res.json(result);
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });
}

async function getGitHubRepoId(repo, githubToken) {
  const { res, data } = await ghFetch(`https://api.github.com/repos/${repo}`, githubToken);
  if (!res.ok) throw new Error(data.message || 'Could not resolve GitHub repo');
  return data.id;
}

async function triggerVercelDeploy({ token, repo, branch, projectName, githubToken }) {
  let repoId = null;
  if (githubToken) {
    try {
      repoId = await getGitHubRepoId(repo, githubToken);
    } catch (e) {
      console.warn('Vercel deploy: GitHub repo id lookup failed:', e.message);
    }
  }

  const body = {
    name: projectName,
    target: 'production',
    ...(repoId ? {
      gitSource: {
        type: 'github',
        repoId,
        ref: branch || 'main'
      }
    } : {
      meta: { githubRepo: repo, branch }
    })
  };

  const deployRes = await fetch('https://api.vercel.com/v13/deployments', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'CodeSync-IDE'
    },
    body: JSON.stringify(body)
  });

  const data = await deployRes.json().catch(() => ({}));
  if (!deployRes.ok) {
    const msg = data.error?.message || data.message || JSON.stringify(data);
    throw new Error(`Vercel: ${msg}`);
  }

  const url = data.url
    ? `https://${data.url}`
    : (data.alias?.[0] ? `https://${data.alias[0]}` : null);

  return {
    deploymentId: data.id,
    url,
    inspectorUrl: data.inspectorUrl,
    state: data.readyState || data.status,
    projectName
  };
}

async function triggerRenderDeploy({ apiKey, repo, branch, serviceName, serviceId, runtime }) {
  const repoUrl = `https://github.com/${repo}`;
  const headers = {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent': 'CodeSync-IDE'
  };

  let sid = serviceId;

  if (!sid) {
    const listRes = await fetch('https://api.render.com/v1/services?limit=100', { headers });
    const listData = await listRes.json().catch(() => []);
    const existing = (Array.isArray(listData) ? listData : []).find(item => {
      const s = item.service || item;
      return s.name === serviceName || (s.repo && s.repo.includes(repo));
    });

    if (existing) {
      sid = (existing.service || existing).id;
    }
  }

  if (!sid) {
    const isStatic = runtime === 'static';
    const createBody = isStatic
      ? {
          type: 'static_site',
          name: serviceName,
          repo: repoUrl,
          branch: branch || 'main',
          staticPublishPath: 'frontend',
          autoDeploy: 'yes'
        }
      : {
          type: 'web_service',
          name: serviceName,
          runtime: 'node',
          repo: repoUrl,
          branch: branch || 'main',
          buildCommand: 'cd backend && npm install',
          startCommand: 'cd backend && npm start',
          plan: 'free',
          autoDeploy: 'yes'
        };

    const createRes = await fetch('https://api.render.com/v1/services', {
      method: 'POST',
      headers,
      body: JSON.stringify(createBody)
    });
    const created = await createRes.json().catch(() => ({}));
    if (!createRes.ok) {
      throw new Error(created.message || created.error || 'Failed to create Render service');
    }
    sid = created.id || created.service?.id;
  }

  const deployRes = await fetch(`https://api.render.com/v1/services/${sid}/deploys`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ clearCache: false })
  });
  const deployData = await deployRes.json().catch(() => ({}));
  if (!deployRes.ok) {
    throw new Error(deployData.message || deployData.error || 'Render deploy trigger failed');
  }

  const deploy = deployData.deploy || deployData;
  return {
    serviceId: sid,
    deployId: deploy.id,
    status: deploy.status,
    dashboardUrl: `https://dashboard.render.com`,
    message: 'Render deploy started. Connect the repo in Render dashboard if this is the first deploy.'
  };
}

module.exports = { registerIntegrations, pushFilesToGitHub, triggerVercelDeploy, triggerRenderDeploy };
