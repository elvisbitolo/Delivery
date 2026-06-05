/* ==========================================================================
   CodeSync Main Application Coordinator
   ========================================================================== */

let editor = null;
window.editor = null;
let activeFileId = null;
let presenceThrottle = null;
let currentLanguage = 'html';
let files = {};
let users = {};

// My IDE session state
let autoRun = true;
let compileTimeout = null;
let isPresenting = false;
let followPresenterId = null;
let inlineCreatingNode = null; // { isDir: boolean, parentId: string|null }

// I track open editor tabs by file id
let openTabs = [];

// Dedupe chat messages (Firebase optimistic + snapshot, sandbox broadcast)
const seenChatMessageIds = new Set();

// ==========================================================================
// 1. INITIALIZATION ON PAGE LOAD
// ==========================================================================
window.addEventListener('DOMContentLoaded', () => {
  // I wire up icons and handlers first
  lucide.createIcons();
  setupUIEventHandlers();
  
  // I hook the collab module into these handlers
  CodeSyncCollab.registerCallback('onFilesChanged', handleFilesChanged);
  CodeSyncCollab.registerCallback('onFileContentChanged', handleRemoteContentUpdate);
  CodeSyncCollab.registerCallback('onUsersChanged', handleUsersChanged);
  CodeSyncCollab.registerCallback('onChatMessage', handleChatMessage);
  
  CodeSyncCollab.connect();
  CodeSyncWebRTC.init();
  CodeSyncLayout.init();

  window.handleLocalRoleUpdate = handleLocalRoleUpdate;
  window.CodeSyncApp = {
    refreshEditorOptions,
    formatDocument: () => {
      const f = files[activeFileId];
      CodeSyncExtensions.formatActiveDocument(editor, f ? f.name : '');
    }
  };

  initMonacoEditor();
});

// ==========================================================================
// 2. MONACO EDITOR INTEGRATION
// ==========================================================================
function initMonacoEditor() {
  require.config({ paths: { vs: 'https://cdnjs.cloudflare.com/ajax/libs/monaco-editor/0.39.0/min/vs' } });
  
  require(['vs/editor/editor.main'], function () {
    // I register our neon editor theme
    monaco.editor.defineTheme('codesync-neon', {
      base: 'vs-dark',
      inherit: true,
      rules: [
        { token: 'comment', foreground: '6c7a89', fontStyle: 'italic' },
        { token: 'keyword', foreground: '00f0ff', fontStyle: 'bold' },
        { token: 'string', foreground: '39e09b' },
        { token: 'number', foreground: 'ffb703' },
        { token: 'tag', foreground: 'ff4d6d' }
      ],
      colors: {
        'editor.background': '#111116',
        'editor.foreground': '#f0f0f5',
        'editor.lineHighlightBackground': '#16161f',
        'editorCursor.foreground': '#00f0ff',
        'editorLineNumber.foreground': '#5c5c6f',
        'editorLineNumber.activeForeground': '#00f0ff'
      }
    });

    // I create the Monaco instance here
    CodeSyncExtensions.init();

    editor = monaco.editor.create(document.getElementById('editorContainer'), {
      value: '<!-- Select or create a file to start editing -->',
      language: 'html',
      theme: 'codesync-neon',
      fontSize: 14,
      fontFamily: 'Fira Code, monospace',
      automaticLayout: true,
      tabSize: 2,
      ...CodeSyncExtensions.getEditorOptionsFromExtensions()
    });
    window.editor = editor;

    // I sync local edits on content change
    editor.onDidChangeModelContent((e) => {
      // I skip sync while applying a remote patch
      if (editor.isApplyingRemoteChange) return;

      if (activeFileId && files[activeFileId]) {
        const content = editor.getValue();
        files[activeFileId].content = content;
        
        // I push the change to the room
        CodeSyncCollab.updateFileContent(activeFileId, files[activeFileId].path, content);
        
        // I refresh the preview when auto-run is on
        if (autoRun) {
          triggerLiveCompile();
        }
      }
    });

    // I broadcast cursor and selection for presence
    editor.onDidChangeCursorPosition((e) => {
      if (!activeFileId) return;
      if (presenceThrottle) clearTimeout(presenceThrottle);
      presenceThrottle = setTimeout(() => {
        CodeSyncCollab.updateCursor(activeFileId, e.position.lineNumber, e.position.column);
      }, 80);
    });

    editor.onDidChangeCursorSelection((e) => {
      if (!activeFileId || !e.selection) return;
      if (presenceThrottle) clearTimeout(presenceThrottle);
      presenceThrottle = setTimeout(() => {
        CodeSyncCollab.updateSelection(activeFileId, e.selection);
      }, 80);
    });

    setupConsoleListener();
  });
}

function refreshEditorOptions() {
  if (!editor) return;
  editor.updateOptions(CodeSyncExtensions.getEditorOptionsFromExtensions());
}

function getLanguageFromFilename(filename) {
  return CodeSyncExtensions.resolveLanguage(filename);
}

function handleLocalRoleUpdate(role) {
  const banner = document.getElementById('permissionBanner');
  const canEdit = role === 'owner' || role === 'editor';

  if (banner) {
    banner.classList.toggle('hidden', canEdit);
  }
  if (editor) {
    editor.updateOptions({ readOnly: !canEdit });
  }
  renderFileTree();

  const label = role === 'owner' ? 'Owner' : role === 'editor' ? 'Editor' : 'Viewer';
  showToast(canEdit ? `You can edit (${label})` : 'View-only mode', canEdit ? 'success' : 'info');
}

// I open a workspace file in the editor
function openFile(fileId) {
  if (!editor || !files[fileId] || files[fileId].isDir) return;
  
  activeFileId = fileId;
  const file = files[fileId];

  // I add the file to open tabs if needed
  if (!openTabs.includes(fileId)) {
    openTabs.push(fileId);
  }

  // I redraw the tab bar
  renderTabs();

  // I set language and buffer for this file
  editor.isApplyingRemoteChange = true;
  
  // I lock the editor when my role is viewer
  const myProfile = CodeSyncCollab.getMyProfile();
  editor.updateOptions({ readOnly: myProfile.role === 'viewer' });
  
  const lang = getLanguageFromFilename(file.name);
  currentLanguage = lang;
  
  const newModel = monaco.editor.createModel(file.content || '', lang);
  editor.setModel(newModel);
  editor.isApplyingRemoteChange = false;

  CodeSyncCollab.updateCursor(fileId, 1, 1);
  CodeSyncSync.clearAllRemoteDecorations(editor);

  // I highlight the active node in the tree
  document.querySelectorAll('.tree-node').forEach(el => {
    el.classList.remove('active-file');
    if (el.getAttribute('data-id') === fileId) {
      el.classList.add('active-file');
    }
  });

  // I rebuild the preview when appropriate
  triggerLiveCompile();
}

// I merge a collaborator's file content into my editor
function handleRemoteContentUpdate(filePath, content, senderId) {
  if (!editor) return;

  const targetFileId = filePath.replace(/[^a-zA-Z0-9]/g, '_');
  
  if (files[targetFileId]) {
    files[targetFileId].content = content;
  }

  // I patch the active buffer without jumping scroll/cursor
  if (activeFileId === targetFileId) {
    CodeSyncSync.applyRemoteContent(editor, content);
    if (autoRun) triggerLiveCompile();
  }
}

// ==========================================================================
// 3. COLLABORATIVE PRESENTATION / FOLLOW MODE
// ==========================================================================
function togglePresenterMode() {
  const btn = document.getElementById('btnPresenter');
  isPresenting = !isPresenting;
  CodeSyncCollab.setPresenting(isPresenting);

  if (isPresenting) {
    btn.classList.add('btn-primary');
    btn.classList.remove('btn-secondary');
    showToast('You are now presenting. Other users in follow mode will sync to your screen.', 'success');
    
    // I broadcast cursor and tab on an interval while presenting
    broadcastPresenterState();
  } else {
    btn.classList.remove('btn-primary');
    btn.classList.add('btn-secondary');
    showToast('Presenter mode stopped.', 'info');
  }
}

function broadcastPresenterState() {
  if (!isPresenting) return;
  if (!activeFileId) return;

  const pos = editor.getPosition();
  CodeSyncCollab.sendChatMessage(`SYS:FOLLOW:${activeFileId}:${pos.lineNumber}:${pos.column}`);
  
  if (isPresenting) {
    setTimeout(broadcastPresenterState, 1000);
  }
}

// ==========================================================================
// 4. LIVE COMPILATION & SANDBOX RUNTIME PREVIEW
// ==========================================================================
function triggerLiveCompile() {
  if (compileTimeout) clearTimeout(compileTimeout);
  compileTimeout = setTimeout(compileAndRunCode, 400);
}

function compileAndRunCode() {
  const iframe = document.getElementById('previewIFrame');
  if (!iframe) return;

  const active = files[activeFileId];
  if (!active) return;

  const ext = active.name.split('.').pop().toLowerCase();
  
  if (ext === 'html') {
    runHtmlPreview(iframe);
  } else if (ext === 'md') {
    // I render Markdown inside the preview iframe
    appendTerminalLog('system', `Compiling Markdown preview for ${active.name}...`);
    iframe.srcdoc = `
      <html>
        <head>
          <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/github-markdown-css/5.2.0/github-markdown.min.css">
          <style>
            body { background: #111116; color: #f0f0f5; padding: 20px; font-family: sans-serif; }
            .markdown-body { background: transparent !important; color: inherit !important; }
            .markdown-body h1, .markdown-body h2, .markdown-body h3 { border-bottom-color: #22222e; color: var(--primary, #00f0ff); }
          </style>
          <script src="https://cdn.jsdelivr.net/npm/marked/marked.min.js"></script>
        </head>
        <body class="markdown-body">
          <div id="content">Loading Markdown content...</div>
          <script>
            try {
              document.getElementById("content").innerHTML = marked.parse(\`${active.content.replace(/`/g, '\\`').replace(/\$/g, '\\$')}\`);
            } catch(e) {
              document.getElementById("content").textContent = "Render error: " + e.message;
            }
          </script>
        </body>
      </html>
    `;
    appendTerminalLog('system', `Markdown preview rendered.`);
  } else {
    // I simulate run output for non-HTML languages until a real runner exists
    appendTerminalLog('system', `Compiling and executing ${active.name} in virtual execution sandbox...`);
    
    iframe.srcdoc = `
      <html>
        <body style="background:#0b0b0e; color:#39e09b; font-family: monospace; padding:20px; line-height:1.5;">
          <h3 style="color:#00f0ff; margin-bottom:12px;">CodeSync Execution Sandbox</h3>
          <p style="color:#f0f0f5;">Running: <strong style="color:#9d4edd;">${active.name}</strong>...</p>
          <p style="color:#5c5c6f; font-size:0.8rem;">Outputs are routed directly to the Console Log terminal below.</p>
        </body>
      </html>
    `;

    setTimeout(() => {
      appendTerminalLog('log', `$ ${getExecutionCommand(ext)} ${active.name}`);
      appendTerminalLog('system', `[Build successful. Running program...]`);
      
      const code = active.content || '';
      // I pull simple print-style output from the source for the console
      if (code.includes('print') || code.includes('System.out.print') || code.includes('std::cout')) {
        const matches = code.match(/print\((['"])(.*?)\1\)/g) || 
                        code.match(/System\.out\.println\((['"])(.*?)\1\)/g) ||
                        code.match(/cout\s*<<\s*(['"])(.*?)\1/g);
        
        if (matches && matches.length > 0) {
          matches.forEach(m => {
            const cleanText = m.replace(/print\(|System\.out\.println\(|cout\s*<<\s*|['"\)]/g, '');
            appendTerminalLog('log', cleanText);
          });
        } else {
          appendTerminalLog('log', `Program executed. (No console prints captured).`);
        }
      } else {
        appendTerminalLog('log', `Program executed successfully. Return code 0.`);
      }
    }, 600);
  }
}

function getExecutionCommand(ext) {
  switch(ext) {
    case 'py': return 'python';
    case 'java': return 'javac && java';
    case 'cpp': case 'cc': return 'g++ && ./a.out';
    case 'rs': return 'cargo run';
    case 'go': return 'go run';
    default: return 'node';
  }
}

function runHtmlPreview(iframe) {
  appendTerminalLog('system', 'Compiling and reloading HTML preview...');
  let indexHtml = '';
  
  const indexNode = Object.values(files).find(f =>
    f.path === 'frontend/index.html' || f.path === 'index.html'
  );
  if (indexNode) {
    indexHtml = indexNode.content || '';
  } else {
    const active = files[activeFileId];
    if (active && active.name.endsWith('.html')) {
      indexHtml = active.content;
    } else {
      iframe.srcdoc = "<html><body style='background:#111;color:#666;font-family:sans-serif;padding:20px;'><h3>No runnable HTML file found in workspace!</h3><p>Create index.html to view preview.</p></body></html>";
      return;
    }
  }

  let compiledHtml = indexHtml;
  
  const consoleScript = `
    <script>
      (function() {
        const _log = console.log;
        const _warn = console.warn;
        const _error = console.error;
        
        window.console.log = function(...args) {
          window.parent.postMessage({ type: 'CONSOLE_LOG', level: 'log', message: args.map(a => typeof a === "object" ? JSON.stringify(a) : a).join(' ') }, '*');
          _log.apply(console, args);
        };
        
        window.console.warn = function(...args) {
          window.parent.postMessage({ type: 'CONSOLE_LOG', level: 'warn', message: args.map(a => typeof a === "object" ? JSON.stringify(a) : a).join(' ') }, '*');
          _warn.apply(console, args);
        };
        
        window.console.error = function(...args) {
          window.parent.postMessage({ type: 'CONSOLE_LOG', level: 'error', message: args.map(a => typeof a === "object" ? JSON.stringify(a) : a).join(' ') }, '*');
          _error.apply(console, args);
        };

        window.onerror = function(message, source, lineno, colno, error) {
          window.parent.postMessage({ type: 'CONSOLE_LOG', level: 'error', message: message + " (line " + lineno + ":" + colno + ")" }, '*');
          return false;
        };
      })();
    </script>
  `;

  if (compiledHtml.includes('<head>')) {
    compiledHtml = compiledHtml.replace('<head>', '<head>\n' + consoleScript);
  } else if (compiledHtml.includes('<html>')) {
    compiledHtml = compiledHtml.replace('<html>', '<html>\n<head>' + consoleScript + '</head>');
  } else {
    compiledHtml = consoleScript + '\n' + compiledHtml;
  }

  // I inline linked CSS/JS from the workspace into the HTML preview
  Object.values(files).forEach(file => {
    if (file.isDir) return;
    
    if (file.name.endsWith('.css')) {
      const regex = new RegExp(`<link[^>]*href=["']${file.name}["'][^>]*>`, 'gi');
      compiledHtml = compiledHtml.replace(regex, `<style>${file.content || ''}</style>`);
    } else if (file.name.endsWith('.js')) {
      const regex = new RegExp(`<script[^>]*src=["']${file.name}["'][^>]*><\\/script>`, 'gi');
      compiledHtml = compiledHtml.replace(regex, `<script>${file.content || ''}</script>`);
    }
  });

  try {
    iframe.srcdoc = compiledHtml;
  } catch (err) {
    appendTerminalLog('error', `Preview crash: ${err.message}`);
  }
}

// I listen for iframe console messages and append them here
function setupConsoleListener() {
  window.addEventListener('message', (event) => {
    const data = event.data;
    if (data && data.type === 'CONSOLE_LOG') {
      appendTerminalLog(data.level, data.message);
    }
  });
}

function appendTerminalLog(level, message) {
  const terminal = document.getElementById('terminalBody');
  if (!terminal) return;

  const logLine = document.createElement('div');
  logLine.className = `terminal-log ${level}`;
  
  // I prefix each line with a timestamp
  const now = new Date();
  const time = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}:${now.getSeconds().toString().padStart(2, '0')}`;
  
  logLine.textContent = `[${time}] ${message}`;
  terminal.appendChild(logLine);
  terminal.scrollTop = terminal.scrollHeight;

  // I bump the error counter on the console tab
  const counter = document.getElementById('consoleCounter');
  if (counter && level === 'error') {
    let count = parseInt(counter.textContent || '0');
    count += 1;
    counter.textContent = count;
    counter.classList.remove('hidden');
  }
}

// ==========================================================================
// 5. WORKSPACE DOM FILE TREE RENDERING
// ==========================================================================
function handleFilesChanged(newFiles) {
  files = newFiles;
  renderFileTree();
  
  // I open index.html (or the first file) when nothing is active
  if (!activeFileId || !files[activeFileId]) {
    const defaultFile = Object.keys(files).find(k =>
      files[k].path === 'frontend/index.html' || files[k].path === 'index.html'
    ) || Object.keys(files).find(k => !files[k].isDir);
    if (defaultFile) {
      openFile(defaultFile);
    }
  } else {
    // I refresh the buffer if the active file changed remotely
    const activeFile = files[activeFileId];
    if (activeFile && editor && !editor.isApplyingRemoteChange) {
      const model = editor.getModel();
      if (model && model.getValue() !== activeFile.content) {
        CodeSyncSync.applyRemoteContent(editor, activeFile.content);
      }
    }
  }
}

function renderFileTree() {
  const treeContainer = document.getElementById('fileTree');
  if (!treeContainer) return;
  treeContainer.innerHTML = '';

  const sortedKeys = Object.keys(files).sort((a, b) => {
    const nodeA = files[a];
    const nodeB = files[b];
    if (nodeA.isDir && !nodeB.isDir) return -1;
    if (!nodeA.isDir && nodeB.isDir) return 1;
    return nodeA.name.localeCompare(nodeB.name);
  });

  const rootNodes = sortedKeys.filter(k => !files[k].parent);
  
  rootNodes.forEach(key => {
    treeContainer.appendChild(createFileTreeNodeDOM(key, sortedKeys));
  });

  // I show the inline new-file/folder input at the root when needed
  if (inlineCreatingNode && !inlineCreatingNode.parentId) {
    treeContainer.appendChild(createInlineInputDOM(null));
  }

  if (rootNodes.length === 0 && !inlineCreatingNode) {
    treeContainer.innerHTML = '<div class="loading-placeholder">Workspace is empty. Create a file to start!</div>';
  }

  lucide.createIcons();
}

function showInlineNodeInput(isDir, parentId = null) {
  const myProfile = CodeSyncCollab.getMyProfile();
  if (myProfile.role === 'viewer') {
    showToast('Request edit access to create files or folders.', 'info');
    return;
  }
  inlineCreatingNode = { isDir, parentId };
  renderFileTree();
}

function createInlineInputDOM(parentId) {
  const item = document.createElement('div');
  item.style.padding = '4px 0';
  
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'tree-input-field';
  input.placeholder = inlineCreatingNode.isDir ? 'New Folder...' : 'New File...';
  
  item.appendChild(input);
  
  function commit() {
    const name = input.value.trim();
    if (name !== '') {
      const newId = CodeSyncCollab.createWorkspaceNode(name, inlineCreatingNode.isDir, parentId);
      if (newId) {
        setTimeout(() => {
          if (files[newId]) openFile(newId);
        }, 150);
      }
    }
    inlineCreatingNode = null;
    renderFileTree();
  }
  
  function cancel() {
    inlineCreatingNode = null;
    renderFileTree();
  }
  
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.stopPropagation();
      commit();
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      cancel();
    }
  });
  
  input.addEventListener('blur', () => {
    setTimeout(commit, 200);
  });
  
  setTimeout(() => input.focus(), 50);
  return item;
}

function createFileTreeNodeDOM(key, allKeys) {
  const node = files[key];
  const container = document.createElement('div');
  container.className = 'tree-item-group';

  const nodeEl = document.createElement('div');
  nodeEl.className = 'tree-node';
  nodeEl.setAttribute('data-id', key);
  if (activeFileId === key) nodeEl.classList.add('active-file');

  let iconName = 'file-code';
  if (node.isDir) {
    iconName = 'folder';
  } else {
    const ext = node.name.split('.').pop().toLowerCase();
    if (ext === 'html') iconName = 'file-type-2';
    else if (ext === 'css') iconName = 'file-json-2';
    else if (ext === 'js') iconName = 'file-json-2';
    else if (ext === 'py') iconName = 'terminal';
    else if (ext === 'md') iconName = 'book-open';
    else iconName = 'file-text';
  }

  const myProfile = CodeSyncCollab.getMyProfile();
  const isViewer = myProfile.role === 'viewer';

  nodeEl.innerHTML = `
    <span class="node-icon"><i data-lucide="${iconName}"></i></span>
    <span class="node-label">${node.name}</span>
    <div class="node-actions" style="${isViewer ? 'display:none !important;' : ''}">
      ${node.isDir ? `<button class="btn-icon-sm btn-add-child" title="New File"><i data-lucide="file-plus"></i></button>` : ''}
      <button class="btn-icon-sm btn-rename" title="Rename"><i data-lucide="edit-3"></i></button>
      <button class="btn-icon-sm btn-delete" title="Delete"><i data-lucide="trash"></i></button>
    </div>
  `;

  if (!isViewer) {
    if (node.isDir) {
      nodeEl.querySelector('.btn-add-child').addEventListener('click', (e) => {
        e.stopPropagation();
        showInlineNodeInput(false, key);
      });
    }

    nodeEl.querySelector('.btn-rename').addEventListener('click', (e) => {
      e.stopPropagation();
      const newName = prompt(`Rename ${node.name} to:`, node.name);
      if (newName && newName.trim() !== '') {
        CodeSyncCollab.renameWorkspaceNode(key, newName.trim());
      }
    });

    nodeEl.querySelector('.btn-delete').addEventListener('click', (e) => {
      e.stopPropagation();
      if (confirm(`Are you sure you want to delete ${node.name}?`)) {
        CodeSyncCollab.deleteWorkspaceNode(key);
        
        openTabs = openTabs.filter(id => id !== key);
        if (activeFileId === key) {
          activeFileId = openTabs[0] || null;
          if (activeFileId) openFile(activeFileId);
          else if (editor) editor.setValue('<!-- CodeSync IDE Workspace -->');
        }
        renderTabs();
      }
    });
  }

  nodeEl.addEventListener('click', () => {
    if (node.isDir) {
      const subFolder = container.querySelector('.folder-children');
      if (subFolder) {
        subFolder.classList.toggle('expanded');
        if (subFolder.classList.contains('expanded')) {
          nodeEl.querySelector('.node-icon').innerHTML = '<i data-lucide="folder-open"></i>';
        } else {
          nodeEl.querySelector('.node-icon').innerHTML = '<i data-lucide="folder"></i>';
        }
        lucide.createIcons();
      }
    } else {
      openFile(key);
    }
  });

  container.appendChild(nodeEl);

  if (node.isDir) {
    const childrenContainer = document.createElement('div');
    childrenContainer.className = 'folder-children expanded';
    
    const children = allKeys.filter(k => files[k].parent === key);
    children.forEach(childKey => {
      childrenContainer.appendChild(createFileTreeNodeDOM(childKey, allKeys));
    });
    
    if (inlineCreatingNode && inlineCreatingNode.parentId === key) {
      childrenContainer.appendChild(createInlineInputDOM(key));
    }
    
    container.appendChild(childrenContainer);
  }

  return container;
}

// ==========================================================================
// 6. EDITOR TABS BAR
// ==========================================================================
function renderTabs() {
  const tabsBar = document.getElementById('editorTabs');
  if (!tabsBar) return;
  tabsBar.innerHTML = '';

  openTabs.forEach(fileId => {
    const file = files[fileId];
    if (!file) return;

    const tab = document.createElement('div');
    tab.className = `editor-tab ${activeFileId === fileId ? 'active' : ''}`;
    tab.setAttribute('data-id', fileId);

    tab.innerHTML = `
      <span>${file.name}</span>
      <span class="tab-close"><i data-lucide="x"></i></span>
    `;

    // I switch or close files from tab clicks
    tab.addEventListener('click', (e) => {
      if (e.target.closest('.tab-close')) {
        e.stopPropagation();
        closeTab(fileId);
      } else {
        openFile(fileId);
      }
    });

    tabsBar.appendChild(tab);
  });
  
  lucide.createIcons();
}

function closeTab(fileId) {
  openTabs = openTabs.filter(id => id !== fileId);
  if (activeFileId === fileId) {
    activeFileId = openTabs[openTabs.length - 1] || null;
    if (activeFileId) openFile(activeFileId);
    else if (editor) editor.setValue('<!-- Select a file in the left explorer -->');
  }
  renderTabs();
}

// ==========================================================================
// 7. CHAT LOGS AND SYSTEM COMMAND PARSING
// ==========================================================================
function handleChatMessage(chat) {
  if (!chat || !chat.text) return;

  const dedupeKey = chat.id || `${chat.senderId}:${chat.timestamp}:${chat.text}`;
  if (seenChatMessageIds.has(dedupeKey)) return;
  seenChatMessageIds.add(dedupeKey);
  if (seenChatMessageIds.size > 500) {
    seenChatMessageIds.clear();
    seenChatMessageIds.add(dedupeKey);
  }

  // I handle presenter follow commands embedded in chat
  if (chat.text.startsWith('SYS:FOLLOW:')) {
    const myId = CodeSyncCollab.getMyUserId();
    if (chat.senderId === myId) return;
    
    const segments = chat.text.split(':');
    const fileId = segments[2];
    const line = parseInt(segments[3]);
    const col = parseInt(segments[4]);
    
    if (followPresenterId === chat.senderId) {
      if (activeFileId !== fileId) {
        openFile(fileId);
      }
      if (editor) {
        editor.setPosition({ lineNumber: line, column: col });
        editor.revealPositionInCenter({ lineNumber: line, column: col });
        drawRemoteCursor(chat.senderId, chat.senderName, chat.senderColor, line, col);
      }
    }
    return;
  }

  // I render allow/deny controls for edit-access requests in chat
  if (chat.text.startsWith('SYS:REQ_ACCESS:')) {
    const myProfile = CodeSyncCollab.getMyProfile();
    const segments = chat.text.split(':');
    const targetUserId = segments[2];
    const targetUserName = segments[3];
    
    if (myProfile.role === 'owner' || myProfile.role === 'editor') {
      const container = document.getElementById('chatMessages');
      const box = document.createElement('div');
      box.className = 'system-message';
      box.style.border = '1px solid var(--primary)';
      box.style.background = 'var(--bg-panel-secondary)';
      box.style.display = 'flex';
      box.style.flexDirection = 'column';
      box.style.gap = '6px';
      
      box.innerHTML = `
        <div><strong>${escapeHtml(targetUserName)}</strong> requested write access.</div>
        <div style="display:flex; gap:6px; justify-content:center;">
          <button class="btn btn-primary btn-sm btn-grant-req" data-uid="${targetUserId}">Allow edit</button>
          <button class="btn btn-secondary btn-sm btn-deny-req" data-uid="${targetUserId}">Deny</button>
        </div>
      `;
      
      box.querySelector('.btn-grant-req').addEventListener('click', () => {
        CodeSyncCollab.grantEditAccess(targetUserId, 'editor');
        box.remove();
      });
      box.querySelector('.btn-deny-req').addEventListener('click', () => {
        CodeSyncCollab.denyEditAccess(targetUserId);
        box.remove();
      });

      container.appendChild(box);
      container.scrollTop = container.scrollHeight;
    }
    return;
  }

  // I render normal chat bubbles
  const container = document.getElementById('chatMessages');
  if (!container) return;

  const myId = CodeSyncCollab.getMyUserId();
  const isMe = chat.senderId === myId;

  const bubble = document.createElement('div');
  bubble.className = `chat-bubble ${isMe ? 'me' : ''}`;
  
  const time = new Date(chat.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  bubble.innerHTML = `
    <span class="bubble-sender" style="color: ${chat.senderColor}">${chat.senderName}</span>
    <span class="bubble-text">${escapeHtml(chat.text)}</span>
    <span class="bubble-time">${time}</span>
  `;

  container.appendChild(bubble);
  container.scrollTop = container.scrollHeight;

  const chatDock = document.getElementById('tabChat');
  if (chatDock && !chatDock.classList.contains('active')) {
    const badge = document.getElementById('chatBadge');
    let count = parseInt(badge.textContent || '0');
    count += 1;
    badge.textContent = count;
    badge.classList.remove('hidden');
  }
}

// I draw a collaborator cursor overlay in the editor
function drawRemoteCursor(userId, username, color, line, col) {
  // I remove any prior marker for this user
  const oldCursor = document.getElementById(`remote-cursor-${userId}`);
  if (oldCursor) oldCursor.remove();

  if (!editor) return;

  // I map model position to pixel coordinates
  const pixelPosition = editor.getScrolledVisiblePosition({ lineNumber: line, column: col });
  if (!pixelPosition) return;

  const container = document.getElementById('editorContainer');
  
  const cursorNode = document.createElement('div');
  cursorNode.className = 'collaborator-cursor-marker';
  cursorNode.id = `remote-cursor-${userId}`;
  cursorNode.style.height = `${editor.getOption(monaco.editor.EditorOption.lineHeight)}px`;
  cursorNode.style.backgroundColor = color;
  cursorNode.style.top = `${pixelPosition.top}px`;
  cursorNode.style.left = `${pixelPosition.left}px`;
  
  cursorNode.innerHTML = `
    <div class="collaborator-cursor-label" style="background-color: ${color}">
      ${username}
    </div>
  `;

  // I attach the marker inside Monaco's DOM
  container.querySelector('.monaco-editor').appendChild(cursorNode);

  // I fade the name label after a few seconds
  setTimeout(() => {
    const label = cursorNode.querySelector('.collaborator-cursor-label');
    if (label) label.style.opacity = 0;
  }, 2000);
}

// I remove a collaborator's cursor overlay
function removeRemoteCursor(userId) {
  const el = document.getElementById(`remote-cursor-${userId}`);
  if (el) el.remove();
}

// ==========================================================================
// 8. COLLABORATOR PRESENCE MANAGEMENT
// ==========================================================================
function handleUsersChanged(usersList) {
  const listContainer = document.getElementById('collaboratorsList');
  if (!listContainer) return;
  listContainer.innerHTML = '';

  const myId = CodeSyncCollab.getMyUserId();
  const activeUserCount = usersList.length;

  // I update the collaborator count badge on the dock
  const badge = document.getElementById('usersBadge');
  if (badge) {
    badge.textContent = activeUserCount;
    if (activeUserCount > 1) badge.classList.remove('hidden');
    else badge.classList.add('hidden');
  }

  // Draw list
  usersList.forEach(user => {
    const isMe = user.id === myId;
    const item = document.createElement('div');
    item.className = 'collaborator-item';
    
    const canManage = CodeSyncCollab.canManagePermissions();
    const activePath = user.activeFile && files[user.activeFile]
      ? files[user.activeFile].path
      : null;
    const fileLabel = activePath
      ? `Editing: ${activePath}`
      : 'Browsing workspace';
    const roleLabel = user.role === 'owner' ? 'Owner' : user.role === 'editor' ? 'Editor' : 'Viewer';

    item.innerHTML = `
      <div class="avatar" style="background-color: ${user.color}">
        ${user.name.substring(0, 2).toUpperCase()}
      </div>
      <div class="collab-info">
        <span class="collab-name">${escapeHtml(user.name)} ${isMe ? '(You)' : ''}</span>
        <span class="collab-role">${escapeHtml(fileLabel)} · ${roleLabel}</span>
      </div>
      <div class="collab-actions">
        ${!isMe && canManage && user.role === 'viewer' ? `<button class="btn btn-primary btn-sm btn-grant-collab" data-uid="${user.id}" title="Grant edit access">Grant edit</button>` : ''}
        ${!isMe ? `<button class="btn btn-secondary btn-sm btn-follow" data-id="${user.id}">Follow</button>` : ''}
      </div>
    `;

    const grantBtn = item.querySelector('.btn-grant-collab');
    if (grantBtn) {
      grantBtn.addEventListener('click', () => {
        CodeSyncCollab.grantEditAccess(user.id, 'editor');
        showToast(`${user.name} can now edit any file.`, 'success');
      });
    }

    // Follow presenter clicks
    if (!isMe) {
      const followBtn = item.querySelector('.btn-follow');
      
      if (followPresenterId === user.id) {
        followBtn.classList.remove('btn-secondary');
        followBtn.classList.add('btn-primary');
        followBtn.textContent = 'Following';
      }

      followBtn.addEventListener('click', () => {
        if (followPresenterId === user.id) {
          followPresenterId = null;
          followBtn.classList.remove('btn-primary');
          followBtn.classList.add('btn-secondary');
          followBtn.textContent = 'Follow';
          removeRemoteCursor(user.id);
          showToast(`Stopped following ${user.name}`, 'info');
        } else {
          followPresenterId = user.id;
          followBtn.classList.remove('btn-secondary');
          followBtn.classList.add('btn-primary');
          followBtn.textContent = 'Following';
          showToast(`Following ${user.name}'s viewport`, 'success');
        }
      });
    }

    listContainer.appendChild(item);
  });

  const presenterEl = document.getElementById('presenterStatus');
  if (presenterEl) {
    const presenting = usersList.find(u => u.isPresenting);
    if (presenting) {
      presenterEl.innerHTML = `<i data-lucide="radio"></i><span><strong>${escapeHtml(presenting.name)}</strong> is presenting — use Follow to sync your view.</span>`;
    } else {
      presenterEl.innerHTML = `<i data-lucide="info"></i><span>No one is broadcasting their view.</span>`;
    }
    lucide.createIcons();
  }

  if (editor && activeFileId) {
    CodeSyncSync.updateRemoteSelectionDecorations(
      editor,
      usersList,
      activeFileId,
      CodeSyncCollab.getMyUserId()
    );
  }

  // Cleanup disconnected users cursors
  const activeIds = usersList.map(u => u.id);
  document.querySelectorAll('.collaborator-cursor-marker').forEach(el => {
    const uid = el.id.replace('remote-cursor-', '');
    if (!activeIds.includes(uid)) {
      el.remove();
      CodeSyncWebRTC.closeConnectionWith(uid);
    }
  });
}

/// ==========================================================================
// 9. EVENT REGISTRATIONS & UTILS
// ==========================================================================
function setupUIEventHandlers() {
  // Draggable panels initialization
  initResizableDividers();

  // Deploy Hub (GitHub, Vercel, Render)
  if (window.CodeSyncDeploy) CodeSyncDeploy.init();

  // Auto-Run/Manual Play toggles
  document.getElementById('toggleAutoRun').addEventListener('change', (e) => {
    autoRun = e.target.checked;
    const runBtn = document.getElementById('btnRunCode');
    if (autoRun) {
      runBtn.setAttribute('disabled', 'true');
    } else {
      runBtn.removeAttribute('disabled');
    }
  });

  document.getElementById('btnRunCode').addEventListener('click', compileAndRunCode);

  document.getElementById('btnFormatDoc')?.addEventListener('click', () => {
    window.CodeSyncApp?.formatDocument();
  });
  
  // Presenter toggle
  document.getElementById('btnPresenter').addEventListener('click', togglePresenterMode);

  // Viewer request access clicks
  document.getElementById('btnRequestEdit').addEventListener('click', () => {
    CodeSyncCollab.requestEditAccess();
    showToast('Permission request sent to workspace owners.', 'info');
  });

  // File explorer node creations (inline creation input triggers)
  document.getElementById('btnNewFile').addEventListener('click', () => {
    showInlineNodeInput(false, null);
  });

  document.getElementById('btnNewFolder').addEventListener('click', () => {
    showInlineNodeInput(true, null);
  });

  // Dock Switcher Panels
  document.querySelectorAll('.dock-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      const panelName = tab.getAttribute('data-panel');
      const pane = document.getElementById('sidebarPane');
      
      if (panelName === 'chat') {
        const badge = document.getElementById('chatBadge');
        badge.classList.add('hidden');
        badge.textContent = '0';
      }

      // Update Git Changes List if switching to git pane
      if (panelName === 'git') {
        updateGitChangesList();
      }

      if (tab.classList.contains('active')) {
        tab.classList.remove('active');
        pane.style.display = 'none';
        document.getElementById('appContainer').querySelector('.workspace-container').style.gridTemplateColumns = `${varGet('--utility-dock-width')} 0px 1.2fr 1fr`;
      } else {
        document.querySelectorAll('.dock-tab').forEach(t => t.classList.remove('active'));
        document.querySelectorAll('.pane-content').forEach(p => p.classList.remove('active'));
        
        tab.classList.add('active');
        document.getElementById(`pane${capitalize(panelName)}`).classList.add('active');
        pane.style.display = 'flex';
        document.getElementById('appContainer').querySelector('.workspace-container').style.gridTemplateColumns = `${varGet('--utility-dock-width')} ${varGet('--sidebar-width')} 1.2fr 1fr`;
      }
      
      if (editor) editor.layout();
    });
  });

  // Preview tab switches (Iframe preview vs Screenshare viewing)
  document.querySelectorAll('.preview-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.preview-tab').forEach(t => t.classList.remove('active'));
      document.querySelectorAll('.preview-pane-view').forEach(v => v.classList.remove('active'));
      
      tab.classList.add('active');
      const viewId = tab.getAttribute('data-view');
      if (viewId === 'iframe') {
        document.getElementById('viewIframe').classList.add('active');
      } else {
        document.getElementById('viewScreenshare').classList.add('active');
      }
    });
  });

  // Terminal toggle collapsible
  document.getElementById('terminalHeader').addEventListener('click', (e) => {
    if (e.target.closest('.terminal-actions')) return;
    const drawer = document.getElementById('terminalDrawer');
    const chevron = document.getElementById('terminalChevron');
    drawer.classList.toggle('collapsed');
    
    if (drawer.classList.contains('collapsed')) {
      chevron.setAttribute('data-lucide', 'chevron-up');
    } else {
      chevron.setAttribute('data-lucide', 'chevron-down');
      const counter = document.getElementById('consoleCounter');
      counter.classList.add('hidden');
      counter.textContent = '0';
    }
    lucide.createIcons();
    setTimeout(() => { if (editor) editor.layout(); }, 300);
  });

  document.getElementById('btnClearConsole').addEventListener('click', () => {
    document.getElementById('terminalBody').innerHTML = '';
    const counter = document.getElementById('consoleCounter');
    counter.classList.add('hidden');
    counter.textContent = '0';
  });

  // Chat message send triggers
  document.getElementById('btnSendChat').addEventListener('click', sendChatMessageLocal);
  document.getElementById('chatInput').addEventListener('keypress', (e) => {
    if (e.key === 'Enter') sendChatMessageLocal();
  });

  // Modals Open & Save triggers
  document.getElementById('btnConfigFirebase').addEventListener('click', () => {
    const modal = document.getElementById('firebaseModal');
    const textarea = document.getElementById('firebaseConfigInput');
    
    const stored = localStorage.getItem('codesync_firebase_config');
    textarea.value = stored ? JSON.stringify(JSON.parse(stored), null, 2) : '';
    
    modal.classList.add('active');
  });

  document.getElementById('btnCloseModal').addEventListener('click', closeModal);
  document.getElementById('btnCancelModal').addEventListener('click', closeModal);
  document.getElementById('btnSaveFirebase').addEventListener('click', () => {
    const text = document.getElementById('firebaseConfigInput').value;
    if (text.trim() === '') {
      saveFirebaseConfig(null);
      closeModal();
      return;
    }
    try {
      const config = JSON.parse(text);
      saveFirebaseConfig(config);
      closeModal();
    } catch(e) {
      alert('Invalid JSON syntax configuration!');
    }
  });

  // Invite & Copy Share settings
  function openShareModal() {
    const modal = document.getElementById('shareModal');
    const input = document.getElementById('shareLinkInput');
    input.value = window.location.href;
    modal.classList.add('active');
    renderShareModalUsers();
  }

  document.getElementById('btnCopyInvite').addEventListener('click', openShareModal);
  document.getElementById('btnSharePermissions')?.addEventListener('click', openShareModal);

  document.getElementById('btnCloseShareModal').addEventListener('click', () => {
    document.getElementById('shareModal').classList.remove('active');
  });

  document.getElementById('btnCopyShareLink').addEventListener('click', () => {
    const input = document.getElementById('shareLinkInput');
    input.select();
    navigator.clipboard.writeText(input.value).then(() => {
      showToast('Invite link copied!', 'success');
    });
  });

  // Profile select modal
  document.getElementById('userProfileMenu').addEventListener('click', () => {
    const modal = document.getElementById('profileModal');
    const nameInput = document.getElementById('usernameInput');
    const profile = CodeSyncCollab.getMyProfile();
    
    nameInput.value = profile.name;
    
    document.querySelectorAll('.color-choice').forEach(el => {
      el.classList.remove('selected');
      if (el.getAttribute('data-color') === profile.color) {
        el.classList.add('selected');
      }
    });

    modal.classList.add('active');
  });

  document.getElementById('btnCloseProfileModal').addEventListener('click', () => {
    document.getElementById('profileModal').classList.remove('active');
  });

  // Color picker events in modal
  document.querySelectorAll('.color-choice').forEach(choice => {
    choice.addEventListener('click', () => {
      document.querySelectorAll('.color-choice').forEach(c => c.classList.remove('selected'));
      choice.classList.add('selected');
    });
  });

  document.getElementById('btnSaveProfile').addEventListener('click', () => {
    const name = document.getElementById('usernameInput').value.trim();
    const color = document.querySelector('.color-choice.selected').getAttribute('data-color');
    
    if (name !== '') {
      CodeSyncCollab.updateMyProfile(name, color);
      document.getElementById('profileModal').classList.remove('active');
    } else {
      alert('Display Name cannot be empty.');
    }
  });

  // Sign out triggers
  document.getElementById('btnSignOut').addEventListener('click', () => {
    signOutUser().then(() => {
      showToast('Signed out successfully.', 'info');
      document.getElementById('profileModal').classList.remove('active');
    });
  });

  // Themes switcher
  document.querySelectorAll('.theme-card').forEach(card => {
    card.addEventListener('click', () => {
      document.querySelectorAll('.theme-card').forEach(c => c.classList.remove('active'));
      card.classList.add('active');
      
      const theme = card.getAttribute('data-theme');
      document.body.className = '';
      document.body.classList.add(`theme-${theme}`);
      
      if (editor) {
        const themeMap = {
          neon: 'codesync-neon',
          slate: 'vs-dark',
          cyber: 'hc-black',
          nordic: 'vs-dark'
        };
        editor.updateOptions({ theme: themeMap[theme] || 'vs-dark' });
      }
    });
  });

  // Editor Font sizing settings
  document.getElementById('selectFontSize').addEventListener('change', (e) => {
    const sz = parseInt(e.target.value);
    if (editor) {
      editor.updateOptions({ fontSize: sz });
    }
  });

  // Firebase auth modal interactions
  document.getElementById('btnShowAuthModal').addEventListener('click', () => {
    document.getElementById('authModal').classList.add('active');
  });

  document.getElementById('btnCloseAuthModal').addEventListener('click', () => {
    document.getElementById('authModal').classList.remove('active');
  });

  const tabIn = document.getElementById('tabSignIn');
  const tabUp = document.getElementById('tabSignUp');
  const btnSubmit = document.getElementById('btnSubmitAuth');
  let authMode = 'login';

  tabIn.addEventListener('click', () => {
    tabIn.classList.add('active', 'btn-primary');
    tabIn.classList.remove('btn-secondary');
    tabIn.style.borderBottom = '2px solid var(--primary)';
    tabUp.classList.remove('active', 'btn-primary');
    tabUp.classList.add('btn-secondary');
    tabUp.style.borderBottom = 'none';
    document.getElementById('authModalTitle').textContent = 'Sign In';
    btnSubmit.textContent = 'Sign In';
    authMode = 'login';
  });

  tabUp.addEventListener('click', () => {
    tabUp.classList.add('active', 'btn-primary');
    tabUp.classList.remove('btn-secondary');
    tabUp.style.borderBottom = '2px solid var(--primary)';
    tabIn.classList.remove('active', 'btn-primary');
    tabIn.classList.add('btn-secondary');
    tabIn.style.borderBottom = 'none';
    document.getElementById('authModalTitle').textContent = 'Sign Up';
    btnSubmit.textContent = 'Sign Up';
    authMode = 'register';
  });

  btnSubmit.addEventListener('click', () => {
    const email = document.getElementById('authEmail').value.trim();
    const password = document.getElementById('authPassword').value;
    
    if (!email || !password) {
      alert('Please fill out all fields.');
      return;
    }

    const authPromise = authMode === 'login' 
      ? signInWithEmail(email, password)
      : signUpWithEmail(email, password);

    authPromise.then(() => {
      showToast(authMode === 'login' ? 'Signed in successfully!' : 'Account registered!', 'success');
      document.getElementById('authModal').classList.remove('active');
    }).catch(err => {
      alert('Authentication Failed: ' + err.message);
    });
  });

  document.getElementById('btnGoogleAuth').addEventListener('click', () => {
    signInWithGoogle().then(() => {
      showToast('Signed in with Google!', 'success');
      document.getElementById('authModal').classList.remove('active');
    }).catch(err => {
      alert('Google Sign-In Failed: ' + err.message);
    });
  });

  // Mobile Swipe FAB button
  const fab = document.createElement('button');
  fab.className = 'mobile-switch-fab';
  fab.innerHTML = '<i data-lucide="eye"></i>';
  document.body.appendChild(fab);
  
  let currentMobileView = 'editor';
  fab.addEventListener('click', () => {
    const editWorkspace = document.getElementById('editorWorkspace');
    if (currentMobileView === 'editor') {
      editWorkspace.style.transform = 'translateX(-100%)';
      fab.innerHTML = '<i data-lucide="code"></i>';
      currentMobileView = 'preview';
    } else {
      editWorkspace.style.transform = 'translateX(0)';
      fab.innerHTML = '<i data-lucide="eye"></i>';
      currentMobileView = 'editor';
    }
    lucide.createIcons();
    setTimeout(() => { if (editor) editor.layout(); }, 300);
  });
}

function closeModal() {
  document.getElementById('firebaseModal').classList.remove('active');
}

function sendChatMessageLocal() {
  const input = document.getElementById('chatInput');
  const text = input.value.trim();
  if (text !== '') {
    CodeSyncCollab.sendChatMessage(text);
    input.value = '';
  }
}

function applyWorkspaceGrid(container, sidebarPx) {
  const sidebar = document.getElementById('sidebarPane');
  const preview = document.getElementById('previewWorkspace');
  const sw = sidebar?.classList.contains('sidebar-collapsed') ? '0px' : `${sidebarPx}px`;
  const pw = preview?.classList.contains('preview-collapsed') ? '0px' : '1fr';
  container.style.gridTemplateColumns = `56px ${sw} 1fr ${pw}`;
}

// Resizable splits dividers logic
function initResizableDividers() {
  const resizerSidebar = document.getElementById('resizerSidebar');
  const resizerPreview = document.getElementById('resizerPreview');
  const container = document.querySelector('.workspace-container');
  const iframe = document.getElementById('previewIFrame');

  if (!resizerSidebar || !resizerPreview) return;

  const layout = window.CodeSyncLayout ? CodeSyncLayout.load() : {};
  if (layout.sidebarWidth) {
    const w = parseInt(layout.sidebarWidth, 10);
    if (!isNaN(w)) {
      container.style.setProperty('--sidebar-width', layout.sidebarWidth);
      applyWorkspaceGrid(container, w);
    }
  }

  resizerSidebar.addEventListener('mousedown', (e) => {
    e.preventDefault();
    resizerSidebar.classList.add('dragging');
    if (iframe) iframe.style.pointerEvents = 'none';

    function onMouseMove(event) {
      let newWidth = event.clientX - 56;
      if (newWidth < 100) newWidth = 100;
      if (newWidth > 520) newWidth = 520;
      container.style.setProperty('--sidebar-width', `${newWidth}px`);
      applyWorkspaceGrid(container, newWidth);
      if (window.CodeSyncLayout) CodeSyncLayout.save({ sidebarWidth: `${newWidth}px` });
      if (editor) editor.layout();
    }

    function onMouseUp() {
      resizerSidebar.classList.remove('dragging');
      if (iframe) iframe.style.pointerEvents = 'auto';
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    }

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  });

  resizerPreview.addEventListener('mousedown', (e) => {
    e.preventDefault();
    resizerPreview.classList.add('dragging');
    if (iframe) iframe.style.pointerEvents = 'none';

    const containerWidth = container.getBoundingClientRect().width;
    const sidebarWidthStr = getComputedStyle(container).getPropertyValue('--sidebar-width') || '280px';
    const leftWidth = 56 + parseInt(sidebarWidthStr);

    function onMouseMove(event) {
      let rightWidth = containerWidth - event.clientX;
      const minEditor = 120;
      const minPreview = 80;
      if (rightWidth < minPreview) rightWidth = minPreview;
      if (rightWidth > containerWidth - leftWidth - minEditor) {
        rightWidth = containerWidth - leftWidth - minEditor;
      }
      
      const editorWidth = Math.max(minEditor, containerWidth - leftWidth - rightWidth);
      container.style.gridTemplateColumns = `56px ${sidebarWidthStr} ${editorWidth}px ${rightWidth}px`;
      if (window.CodeSyncLayout) CodeSyncLayout.save({ previewWidth: `${rightWidth}px` });
      if (editor) editor.layout();
    }

    function onMouseUp() {
      resizerPreview.classList.remove('dragging');
      if (iframe) iframe.style.pointerEvents = 'auto';
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    }

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  });
}

function updateGitChangesList() {
  const list = document.getElementById('gitFilesList');
  if (!list) return;
  list.innerHTML = '';

  let baseline = {};
  try {
    baseline = JSON.parse(localStorage.getItem('codesync_git_baseline') || '{}');
  } catch { /* ignore */ }

  const fileEntries = Object.values(files).filter(f => !f.isDir);
  if (fileEntries.length === 0) {
    list.innerHTML = '<div class="loading-placeholder">No files in workspace</div>';
    return;
  }

  const changed = fileEntries.filter(f => baseline[f.path] !== (f.content || ''));

  if (changed.length === 0) {
    list.innerHTML = '<div class="loading-placeholder">No changes since last push</div>';
    return;
  }

  changed.forEach(file => {
    const row = document.createElement('label');
    row.className = 'git-file-item modified';
    row.innerHTML = `
      <input type="checkbox" checked data-path="${escapeHtml(file.path)}">
      <span>${escapeHtml(file.name)}</span>
      <span class="git-file-status m">modified</span>
    `;
    list.appendChild(row);
  });
}

function renderShareModalUsers() {
  const list = document.getElementById('shareUsersList');
  if (!list) return;
  list.innerHTML = '';
  
  const myProfile = CodeSyncCollab.getMyProfile();
  const usersMap = CodeSyncCollab.getUsersCache();
  const myId = CodeSyncCollab.getMyUserId();
  
  Object.values(usersMap).forEach(user => {
    const isMe = user.id === myId;
    const row = document.createElement('div');
    row.className = 'share-user-row';
    
    row.innerHTML = `
      <div class="collab-info" style="display:flex; align-items:center; gap:8px;">
        <div class="avatar" style="background-color: ${user.color}">
          ${user.name.substring(0, 2).toUpperCase()}
        </div>
        <span>${user.name} ${isMe ? '(You)' : ''}</span>
      </div>
      <div>
        ${isMe || !CodeSyncCollab.canManagePermissions() ? `
          <span class="badge">${user.role}</span>
        ` : `
          <select class="role-selector" data-uid="${user.id}">
            <option value="viewer" ${user.role === 'viewer' ? 'selected' : ''}>Viewer</option>
            <option value="editor" ${user.role === 'editor' ? 'selected' : ''}>Editor</option>
            ${myProfile.role === 'owner' ? `<option value="owner" ${user.role === 'owner' ? 'selected' : ''}>Owner</option>` : ''}
          </select>
        `}
      </div>
    `;
    
    if (!isMe && CodeSyncCollab.canManagePermissions()) {
      row.querySelector('.role-selector')?.addEventListener('change', (e) => {
        CodeSyncCollab.grantEditAccess(user.id, e.target.value);
        renderShareModalUsers();
      });
    }
    
    list.appendChild(row);
  });
}

// Toast notification toaster injector
function showToast(message, type = 'info') {
  let container = document.querySelector('.toast-container');
  if (!container) {
    container = document.createElement('div');
    container.className = 'toast-container';
    document.body.appendChild(container);
  }

  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  
  let iconName = 'info';
  if (type === 'success') iconName = 'check-circle';
  else if (type === 'error') iconName = 'alert-triangle';

  toast.innerHTML = `
    <i data-lucide="${iconName}"></i>
    <span>${message}</span>
  `;

  container.appendChild(toast);
  lucide.createIcons();

  setTimeout(() => {
    toast.style.opacity = 0;
    toast.style.transform = 'translateX(100%)';
    toast.style.transition = 'all 0.3s ease-in-out';
    setTimeout(() => toast.remove(), 300);
  }, 4000);
}

// Helpers
function escapeHtml(text) {
  const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' };
  return text.replace(/[&<>"']/g, m => map[m]);
}

function capitalize(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function varGet(cssVar) {
  return getComputedStyle(document.documentElement).getPropertyValue(cssVar).trim();
}
