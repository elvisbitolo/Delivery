/* ==========================================================================

   CodeSync Extensions — languages, themes, editor enhancements

   ========================================================================== */



const CodeSyncExtensions = (() => {

  const STORAGE_KEY = 'codesync_installed_extensions';



  const CATALOG = [

    { id: 'lang-php', name: 'PHP', type: 'language', ext: ['php'] },

    { id: 'lang-ruby', name: 'Ruby', type: 'language', ext: ['rb'] },

    { id: 'lang-swift', name: 'Swift', type: 'language', ext: ['swift'] },

    { id: 'lang-kotlin', name: 'Kotlin', type: 'language', ext: ['kt', 'kts'] },

    { id: 'lang-scala', name: 'Scala', type: 'language', ext: ['scala'] },

    { id: 'lang-sql', name: 'SQL', type: 'language', ext: ['sql'] },

    { id: 'lang-shell', name: 'Shell / Bash', type: 'language', ext: ['sh', 'bash', 'zsh'] },

    { id: 'lang-yaml', name: 'YAML', type: 'language', ext: ['yaml', 'yml'] },

    { id: 'lang-xml', name: 'XML', type: 'language', ext: ['xml', 'svg'] },

    { id: 'lang-vue', name: 'Vue', type: 'language', ext: ['vue'] },

    { id: 'lang-docker', name: 'Dockerfile', type: 'language', ext: ['dockerfile'] },

    { id: 'lang-lua', name: 'Lua', type: 'language', ext: ['lua'] },

    { id: 'lang-r', name: 'R', type: 'language', ext: ['r'] },

    { id: 'lang-dart', name: 'Dart', type: 'language', ext: ['dart'] },

    { id: 'lang-perl', name: 'Perl', type: 'language', ext: ['pl', 'pm'] },

    { id: 'lang-elixir', name: 'Elixir', type: 'language', ext: ['ex', 'exs'] },

    { id: 'lang-clojure', name: 'Clojure', type: 'language', ext: ['clj', 'cljs'] },

    { id: 'lang-haskell', name: 'Haskell', type: 'language', ext: ['hs'] },

    { id: 'lang-powershell', name: 'PowerShell', type: 'language', ext: ['ps1', 'psm1'] },

    { id: 'lang-toml', name: 'TOML / INI', type: 'language', ext: ['toml', 'ini'] },

    { id: 'lang-hcl', name: 'Terraform (HCL)', type: 'language', ext: ['tf', 'hcl'] },

    { id: 'lang-markdown', name: 'Markdown', type: 'language', ext: ['md', 'markdown'] },

    { id: 'fmt-prettier', name: 'Format Document (Prettier-style)', type: 'formatter', ext: ['js', 'ts', 'json', 'css', 'html'] },

    { id: 'feat-minimap', name: 'Editor Minimap', type: 'feature' },

    { id: 'feat-bracket-color', name: 'Bracket Pair Colorization', type: 'feature' },

    { id: 'feat-wordwrap-off', name: 'Disable Word Wrap', type: 'feature' }

  ];



  const ALL_LANGUAGE_IDS = CATALOG.filter(e => e.type === 'language').map(e => e.id);



  function getInstalled() {

    try {

      const raw = localStorage.getItem(STORAGE_KEY);

      if (raw) return JSON.parse(raw);

    } catch { /* ignore */ }

    return ALL_LANGUAGE_IDS.slice();

  }



  function saveInstalled(ids) {

    localStorage.setItem(STORAGE_KEY, JSON.stringify(ids));

  }



  function isInstalled(id) {

    return getInstalled().includes(id);

  }



  function install(id) {

    const list = getInstalled();

    if (!list.includes(id)) {

      list.push(id);

      saveInstalled(list);

    }

    applyExtension(id);

    renderExtensionsPanel();

    if (window.CodeSyncApp && window.CodeSyncApp.refreshEditorOptions) {

      window.CodeSyncApp.refreshEditorOptions();

    }

  }



  function uninstall(id) {

    saveInstalled(getInstalled().filter(x => x !== id));

    renderExtensionsPanel();

    if (window.CodeSyncApp && window.CodeSyncApp.refreshEditorOptions) {

      window.CodeSyncApp.refreshEditorOptions();

    }

  }



  /** Map file extension → Monaco language id (broad built-in + extension set). */

  function resolveLanguage(filename) {

    const baseName = (filename || '').split('/').pop() || filename || '';

    const lower = baseName.toLowerCase();

    if (lower === 'dockerfile' || lower.startsWith('dockerfile.')) return 'dockerfile';

    if (lower === 'makefile') return 'makefile';



    const ext = (baseName.split('.').pop() || '').toLowerCase();

    const base = {

      html: 'html', htm: 'html', xhtml: 'html',

      css: 'css', scss: 'scss', sass: 'scss', less: 'less',

      js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',

      ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',

      json: 'json', jsonc: 'json',

      md: 'markdown', markdown: 'markdown',

      py: 'python', pyw: 'python', ipynb: 'python',

      java: 'java', jsp: 'java',

      cpp: 'cpp', cc: 'cpp', cxx: 'cpp', h: 'cpp', hpp: 'cpp', hh: 'cpp',

      c: 'c',

      cs: 'csharp',

      go: 'go', mod: 'go',

      rs: 'rust',

      php: 'php',

      rb: 'ruby', erb: 'ruby',

      swift: 'swift',

      kt: 'kotlin', kts: 'kotlin',

      scala: 'scala', sc: 'scala',

      sql: 'sql', mysql: 'sql', pgsql: 'sql',

      sh: 'shell', bash: 'shell', zsh: 'shell',

      yaml: 'yaml', yml: 'yaml',

      xml: 'xml', svg: 'xml', xsd: 'xml',

      vue: 'html',

      dockerfile: 'dockerfile',

      lua: 'lua',

      r: 'r',

      dart: 'dart',

      pl: 'perl', pm: 'perl',

      ex: 'elixir', exs: 'elixir',

      clj: 'clojure', cljs: 'clojure', cljc: 'clojure',

      hs: 'haskell', lhs: 'haskell',

      tf: 'hcl', hcl: 'hcl',

      toml: 'ini', ini: 'ini', cfg: 'ini', conf: 'ini',

      bat: 'bat', cmd: 'bat',

      ps1: 'powershell', psm1: 'powershell',

      vb: 'vb', vbs: 'vb',

      fs: 'fsharp', fsx: 'fsharp',

      ml: 'fsharp', mli: 'fsharp',

      pas: 'pascal', pp: 'pascal',

      groovy: 'groovy', gradle: 'groovy',

      jl: 'julia',

      nim: 'nim',

      zig: 'zig',

      v: 'verilog', sv: 'verilog',

      proto: 'protobuf',

      graphql: 'graphql', gql: 'graphql',

      sol: 'sol',

      coffee: 'coffeescript',

      handlebars: 'handlebars', hbs: 'handlebars',

      mustache: 'handlebars',

      tex: 'latex', latex: 'latex',

      bib: 'bibtex',

      rst: 'restructuredtext',

      log: 'log',

      diff: 'diff',

      patch: 'diff'

    };

    return base[ext] || 'plaintext';

  }



  function registerAllMonacoLanguages() {

    if (typeof monaco === 'undefined') return;

    const ids = new Set();

    CATALOG.filter(e => e.type === 'language').forEach(item => {

      item.ext.forEach(ext => ids.add(resolveLanguage('file.' + ext)));

    });

    Object.values({

      html: 1, css: 1, javascript: 1, typescript: 1, json: 1, python: 1, java: 1,

      cpp: 1, c: 1, csharp: 1, go: 1, rust: 1, php: 1, ruby: 1, swift: 1, kotlin: 1,

      scala: 1, sql: 1, shell: 1, yaml: 1, xml: 1, markdown: 1, dockerfile: 1,

      lua: 1, r: 1, dart: 1, perl: 1, elixir: 1, clojure: 1, haskell: 1, hcl: 1,

      ini: 1, bat: 1, powershell: 1, vb: 1, fsharp: 1, pascal: 1, groovy: 1,

      julia: 1, nim: 1, zig: 1, verilog: 1, protobuf: 1, graphql: 1, sol: 1,

      coffeescript: 1, handlebars: 1, latex: 1, restructuredtext: 1, log: 1, diff: 1

    }).forEach((_, id) => ids.add(id));



    ids.forEach(id => {

      try {

        monaco.languages.register({ id });

      } catch { /* already registered */ }

    });

  }



  function applyExtension(id) {

    registerAllMonacoLanguages();

    const item = CATALOG.find(e => e.id === id);

    if (!item || typeof monaco === 'undefined') return;

    if (item.type === 'feature') return;

  }



  function applyAllInstalled() {

    registerAllMonacoLanguages();

    getInstalled().forEach(applyExtension);

  }



  function getEditorOptionsFromExtensions() {

    const installed = getInstalled();

    return {

      minimap: { enabled: installed.includes('feat-minimap') },

      bracketPairColorization: { enabled: installed.includes('feat-bracket-color') },

      wordWrap: installed.includes('feat-wordwrap-off') ? 'off' : 'on'

    };

  }



  function formatActiveDocument(editor, filename) {

    if (!editor) return;

    const model = editor.getModel();

    if (!model) return;

    const lang = resolveLanguage(filename || 'file.js');

    let text = model.getValue();



    if (['javascript', 'typescript', 'json'].includes(lang)) {

      try {

        if (lang === 'json') text = JSON.stringify(JSON.parse(text), null, 2);

        else {

          text = text

            .replace(/\{\s*/g, '{\n  ')

            .replace(/;\s*/g, ';\n')

            .replace(/\}\s*/g, '\n}\n');

        }

        editor.setValue(text);

        showToast('Document formatted.', 'success');

        return;

      } catch (e) {

        showToast('Format failed: ' + e.message, 'error');

        return;

      }

    }

    showToast('Formatter available for JS/TS/JSON when extension is installed.', 'info');

  }



  function renderExtensionsPanel() {

    const list = document.getElementById('extensionsList');

    if (!list) return;

    list.innerHTML = '';

    const installed = getInstalled();



    CATALOG.forEach(ext => {

      const row = document.createElement('div');

      row.className = 'extension-row';

      const on = installed.includes(ext.id);

      row.innerHTML = `

        <div class="extension-info">

          <strong>${ext.name}</strong>

          <span class="extension-type">${ext.type}</span>

        </div>

        <button class="btn btn-sm ${on ? 'btn-secondary' : 'btn-primary'}" data-ext="${ext.id}">

          ${on ? 'Remove' : 'Install'}

        </button>

      `;

      row.querySelector('button').addEventListener('click', () => {

        if (isInstalled(ext.id)) uninstall(ext.id);

        else install(ext.id);

      });

      list.appendChild(row);

    });

  }



  function init() {

    applyAllInstalled();

    renderExtensionsPanel();

  }



  return {

    init,

    CATALOG,

    getInstalled,

    install,

    uninstall,

    isInstalled,

    resolveLanguage,

    registerAllMonacoLanguages,

    getEditorOptionsFromExtensions,

    formatActiveDocument,

    renderExtensionsPanel

  };

})();


