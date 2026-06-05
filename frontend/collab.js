/* ==========================================================================
   CodeSync Collaboration Controller
   ========================================================================== */

const CodeSyncCollab = (() => {
  let roomId = '';
  let myUser = {
    id: '',
    name: 'Collaborator',
    color: '#00f0ff',
    activeFile: '',
    cursor: { lineNumber: 1, column: 1 },
    selection: null,
    role: 'viewer', // 'owner', 'editor', 'viewer'
    requestingAccess: false,
    isPresenting: false
  };

  const CONTENT_SYNC_MS = 350;
  const pendingContentByFile = {};
  let contentSyncTimer = null;
  
  let broadcastChannel = null;
  let unsubscribeFiles = null;
  let unsubscribeUsers = null;
  let unsubscribeChat = null;
  
  // Local cache of workspace and users
  let filesCache = {};
  let usersCache = {};
  
  // Registered callbacks from main app.js
  let callbacks = {
    onFilesChanged: null,
    onFileContentChanged: null,
    onUsersChanged: null,
    onChatMessage: null
  };

  // Helper to generate unique ID
  function generateUUID() {
    return 'user_' + Math.random().toString(36).substring(2, 15);
  }

  // Choose a random color for avatar if none exists
  const colors = ['#ff3b30', '#ff9500', '#ffcc00', '#34c759', '#007aff', '#af52de', '#ff2d55', '#5856d6'];
  function getRandomColor() {
    return colors[Math.floor(Math.random() * colors.length)];
  }

  // Load profile from storage or create new
  function loadOrCreateProfile() {
    let profile = null;
    try {
      const stored = localStorage.getItem(STORAGE_KEYS.USER_PROFILE);
      if (stored) profile = JSON.parse(stored);
    } catch(e) {}

    if (!profile) {
      profile = {
        name: 'Dev_' + Math.floor(100 + Math.random() * 900),
        color: getRandomColor()
      };
      localStorage.setItem(STORAGE_KEYS.USER_PROFILE, JSON.stringify(profile));
    }
    
    // Check session storage for unique user ID to keep consistent on tab refreshes
    let userId = sessionStorage.getItem('codesync_userid');
    if (!userId) {
      userId = generateUUID();
      sessionStorage.setItem('codesync_userid', userId);
    }

    myUser.id = userId;
    myUser.name = profile.name;
    myUser.color = profile.color;
  }

  // Initialize Room ID
  function initRoom() {
    let hash = window.location.hash.substring(1);
    if (!hash) {
      // Generate a new random room ID
      hash = 'room_' + Math.random().toString(36).substring(2, 9);
      window.location.hash = hash;
    }
    roomId = hash;
    document.getElementById('roomDisplay').textContent = roomId;
  }

  // Subscribe to Events
  function registerCallback(event, cb) {
    callbacks[event] = cb;
  }

  // Set up the collaboration channel
  function connect() {
    loadOrCreateProfile();
    initRoom();
    
    if (isFirebaseConnected && firestoreDb) {
      connectFirebase();
    } else {
      connectSandbox();
    }

    window.addEventListener('beforeunload', () => {
      flushAllPendingContent();
      disconnectUser();
    });
  }

  // DISCONNECT / CLEANUP USER PRESENCE
  function disconnectUser() {
    if (isFirebaseConnected && firestoreDb) {
      firestoreDb.collection('rooms').doc(roomId)
        .collection('users').doc(myUser.id).delete();
    } else if (broadcastChannel) {
      broadcastChannel.postMessage({
        type: 'USER_LEFT',
        userId: myUser.id
      });
    }
  }

  // ==========================================================================
  // 1. FIREBASE INTERACTION PIPELINE
  // ==========================================================================
  function connectFirebase() {
    const roomRef = firestoreDb.collection('rooms').doc(roomId);

    // Determine initial role in Firebase room
    roomRef.collection('users').get().then(snapshot => {
      if (snapshot.empty) {
        myUser.role = 'owner';
      } else {
        const existing = snapshot.docs.find(d => d.id === myUser.id);
        if (existing) {
          myUser.role = existing.data().role || 'viewer';
        } else {
          myUser.role = 'viewer';
        }
      }
      updateUserPresence();
      if (window.handleLocalRoleUpdate) window.handleLocalRoleUpdate(myUser.role);
    });

    // Subscribe to Files
    unsubscribeFiles = roomRef.collection('files').onSnapshot(snapshot => {
      let files = {};
      let hasDocs = !snapshot.empty;
      
      snapshot.forEach(doc => {
        files[doc.id] = doc.data();
      });
      
      // If the room is empty and new, seed it with default files
      if (!hasDocs) {
        seedDefaultFiles();
        return;
      }
      
      // Notify client app
      filesCache = files;
      if (callbacks.onFilesChanged) {
        callbacks.onFilesChanged(files);
      }
    }, err => {
      console.error("Firestore Files sync error:", err);
    });

    // Subscribe to Users
    unsubscribeUsers = roomRef.collection('users').onSnapshot(snapshot => {
      let users = {};
      snapshot.forEach(doc => {
        users[doc.id] = doc.data();
      });
      usersCache = users;

      // React if our local role was updated by owner
      if (users[myUser.id]) {
        const u = users[myUser.id];
        const roleChanged = u.role !== myUser.role;
        myUser.role = u.role || myUser.role;
        myUser.requestingAccess = u.requestingAccess || false;
        myUser.isPresenting = u.isPresenting || false;
        if (roleChanged && window.handleLocalRoleUpdate) {
          window.handleLocalRoleUpdate(myUser.role);
        }
      }

      // Check if other users are requesting edit access and we are editor/owner
      if (myUser.role === 'owner' || myUser.role === 'editor') {
        Object.values(users).forEach(u => {
          if (u.requestingAccess && u.id !== myUser.id) {
            handleAccessRequestToast(u);
          }
        });
      }

      if (callbacks.onUsersChanged) {
        callbacks.onUsersChanged(Object.values(users));
      }
    });

    // Subscribe to Chat (orderBy clientTimestamp so messages appear before server ack)
    unsubscribeChat = roomRef.collection('chat')
      .orderBy('clientTimestamp', 'asc')
      .limitToLast(100)
      .onSnapshot(snapshot => {
        snapshot.docChanges().forEach(change => {
          if (change.type === 'added' && callbacks.onChatMessage) {
            const data = change.doc.data();
            const ts = data.timestamp?.toMillis?.()
              ?? (typeof data.timestamp === 'number' ? data.timestamp : null)
              ?? data.clientTimestamp
              ?? Date.now();
            callbacks.onChatMessage({
              id: change.doc.id,
              senderId: data.senderId,
              senderName: data.senderName,
              senderColor: data.senderColor,
              text: data.text,
              timestamp: ts
            });
          }
        });
      }, err => {
        console.warn('Firestore chat sync error:', err);
      });
  }

  function updateUserPresence() {
    if (!isFirebaseConnected) return;
    const userRef = firestoreDb.collection('rooms').doc(roomId)
      .collection('users').doc(myUser.id);
    
    userRef.set({
      id: myUser.id,
      name: myUser.name,
      color: myUser.color,
      activeFile: myUser.activeFile,
      cursor: myUser.cursor,
      selection: myUser.selection,
      role: myUser.role,
      requestingAccess: myUser.requestingAccess,
      isPresenting: myUser.isPresenting,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    }, { merge: true }).catch(err => {
      console.warn("Failed updating Firestore user presence:", err);
    });
  }

  function seedDefaultFiles() {
    const roomRef = firestoreDb.collection('rooms').doc(roomId);
    const defaults = [
      { id: 'frontend', path: 'frontend', name: 'frontend', isDir: true, content: null, parent: null },
      { id: 'backend', path: 'backend', name: 'backend', isDir: true, content: null, parent: null },
      { id: 'frontend_index_html', path: 'frontend/index.html', name: 'index.html', isDir: false, content: '<!-- Frontend — edit here while a teammate works in backend/ -->\n<div class="card">\n  <h1>Hello, CodeSync!</h1>\n  <p>Open another file (e.g. backend/server.js) in a second tab.</p>\n  <button id="clickBtn">Click Me</button>\n</div>', parent: 'frontend' },
      { id: 'frontend_style_css', path: 'frontend/style.css', name: 'style.css', isDir: false, content: 'body {\n  font-family: sans-serif;\n  display: flex;\n  justify-content: center;\n  align-items: center;\n  min-height: 80vh;\n  background: #0f172a;\n  color: #fff;\n}\n\n.card {\n  background: #1e293b;\n  padding: 30px;\n  border-radius: 12px;\n  text-align: center;\n}', parent: 'frontend' },
      { id: 'frontend_script_js', path: 'frontend/script.js', name: 'script.js', isDir: false, content: 'const btn = document.getElementById("clickBtn");\nif (btn) btn.addEventListener("click", () => alert("From frontend/script.js"));', parent: 'frontend' },
      { id: 'backend_server_js', path: 'backend/server.js', name: 'server.js', isDir: false, content: '// Backend API — collaborators can edit this file in parallel\nconst express = require("express");\nconst app = express();\n\napp.get("/api/health", (req, res) => res.json({ ok: true }));\n\napp.listen(3001, () => console.log("API on :3001"));', parent: 'backend' }
    ];

    const batch = firestoreDb.batch();
    defaults.forEach(file => {
      const docRef = roomRef.collection('files').doc(file.id);
      batch.set(docRef, {
        path: file.path,
        name: file.name,
        isDir: file.isDir,
        content: file.content,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp()
      });
    });
    batch.commit().catch(e => console.error("Error seeding default files:", e));
  }

  // ==========================================================================
  // 2. SANDBOX / LOCAL CHANNEL INTERACTION PIPELINE (BroadcastChannel API)
  // ==========================================================================
  function connectSandbox() {
    broadcastChannel = new BroadcastChannel(`codesync-room-${roomId}`);
    
    // Seed initial mock files
    filesCache = {
      'frontend': { path: 'frontend', name: 'frontend', isDir: true, content: null, parent: null },
      'backend': { path: 'backend', name: 'backend', isDir: true, content: null, parent: null },
      'frontend_index_html': { path: 'frontend/index.html', name: 'index.html', isDir: false, content: '<!-- (Sandbox) Frontend — open backend/server.js in another tab -->\n<div class="card">\n  <h1>Hello Sandbox!</h1>\n  <p>Collaborate on different files at once.</p>\n  <button id="clickBtn">Test</button>\n</div>', parent: 'frontend' },
      'frontend_style_css': { path: 'frontend/style.css', name: 'style.css', isDir: false, content: 'body { font-family: sans-serif; background: #111116; color: #fff; display: flex; justify-content: center; min-height: 80vh; }\n.card { background: #1d1d29; padding: 30px; border-radius: 12px; }', parent: 'frontend' },
      'frontend_script_js': { path: 'frontend/script.js', name: 'script.js', isDir: false, content: 'document.getElementById("clickBtn")?.addEventListener("click", () => alert("frontend/script.js"));', parent: 'frontend' },
      'backend_server_js': { path: 'backend/server.js', name: 'server.js', isDir: false, content: 'const express = require("express");\nconst app = express();\napp.get("/api/health", (req, res) => res.json({ ok: true }));\napp.listen(3001, () => console.log("API :3001"));', parent: 'backend' }
    };

    usersCache = {};
    
    // Determine Sandbox role (first is owner, rest are viewers)
    myUser.role = 'viewer';
    usersCache[myUser.id] = { ...myUser };

    // Broadcast that we have joined
    setTimeout(() => {
      broadcastChannel.postMessage({
        type: 'USER_JOINED',
        user: { ...myUser }
      });
      // Request active state from existing tabs
      broadcastChannel.postMessage({ type: 'REQ_SYNC', senderId: myUser.id });
    }, 200);

    broadcastChannel.onmessage = (event) => {
      const msg = event.data;
      if (!msg) return;

      switch(msg.type) {
        case 'REQ_SYNC':
          // Another tab is asking for files and users
          broadcastChannel.postMessage({
            type: 'RES_SYNC',
            targetId: msg.senderId,
            files: filesCache,
            users: Object.values(usersCache)
          });
          break;

        case 'RES_SYNC':
          // Sync response. Only ingest if targeted at us
          if (msg.targetId === myUser.id) {
            filesCache = msg.files;
            
            // Re-assess sandbox role based on synced list
            const hasOwner = msg.users.some(u => u.role === 'owner');
            if (!hasOwner) {
              myUser.role = 'owner';
            } else {
              myUser.role = 'viewer';
            }

            msg.users.forEach(u => {
              usersCache[u.id] = u;
            });
            usersCache[myUser.id] = { ...myUser };
            
            if (window.handleLocalRoleUpdate) {
              window.handleLocalRoleUpdate(myUser.role);
            }

            if (callbacks.onFilesChanged) callbacks.onFilesChanged(filesCache);
            if (callbacks.onUsersChanged) callbacks.onUsersChanged(Object.values(usersCache));
          }
          break;

        case 'USER_JOINED':
          usersCache[msg.user.id] = msg.user;
          if (callbacks.onUsersChanged) callbacks.onUsersChanged(Object.values(usersCache));
          // Send them our profile too
          broadcastChannel.postMessage({
            type: 'USER_HEARTBEAT',
            user: { ...myUser }
          });
          break;

        case 'USER_HEARTBEAT':
          usersCache[msg.user.id] = msg.user;
          
          // Sync our own role updates in Sandbox mode
          if (msg.user.id === myUser.id && msg.user.role !== myUser.role) {
            myUser.role = msg.user.role;
            myUser.requestingAccess = msg.user.requestingAccess;
            if (window.handleLocalRoleUpdate) {
              window.handleLocalRoleUpdate(myUser.role);
            }
          }

          // Trigger local permission toast if someone is requesting access
          if ((myUser.role === 'owner' || myUser.role === 'editor') && msg.user.requestingAccess && msg.user.id !== myUser.id) {
            handleAccessRequestToast(msg.user);
          }

          if (callbacks.onUsersChanged) callbacks.onUsersChanged(Object.values(usersCache));
          break;

        case 'USER_LEFT':
          delete usersCache[msg.userId];
          if (callbacks.onUsersChanged) callbacks.onUsersChanged(Object.values(usersCache));
          break;

        case 'FILE_CONTENT_CHANGE':
          if (msg.senderId !== myUser.id) {
            if (filesCache[msg.fileId]) {
              filesCache[msg.fileId].content = msg.content;
            }
            if (callbacks.onFileContentChanged) {
              callbacks.onFileContentChanged(msg.filePath, msg.content, msg.senderId);
            }
          }
          break;

        case 'FILE_TREE_CHANGE':
          filesCache = msg.files;
          if (callbacks.onFilesChanged) callbacks.onFilesChanged(filesCache);
          break;

        case 'CHAT_MSG':
          if (callbacks.onChatMessage) {
            callbacks.onChatMessage(msg.chat);
          }
          break;
      }
    };

    // Trigger local load UI
    setTimeout(() => {
      if (callbacks.onFilesChanged) callbacks.onFilesChanged(filesCache);
      if (callbacks.onUsersChanged) callbacks.onUsersChanged(Object.values(usersCache));
      if (window.handleLocalRoleUpdate) window.handleLocalRoleUpdate(myUser.role);
    }, 100);
  }

  function sandboxSendUpdate(msg) {
    if (broadcastChannel) {
      broadcastChannel.postMessage(msg);
    }
  }

  // ==========================================================================
  // 3. COLLABORATION API METHODS called by app.js
  // ==========================================================================

  function flushContentToBackend(fileId) {
    const pending = pendingContentByFile[fileId];
    if (!pending) return;
    delete pendingContentByFile[fileId];

    if (isFirebaseConnected && firestoreDb) {
      firestoreDb.collection('rooms').doc(roomId)
        .collection('files').doc(fileId).update({
          content: pending.content,
          updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        }).catch(err => console.warn("Error updating firestore document content:", err));
    }
  }

  function flushAllPendingContent() {
    Object.keys(pendingContentByFile).forEach(flushContentToBackend);
  }

  // Update file content — local cache immediately; network debounced (Google Docs style)
  function updateFileContent(fileId, filePath, content) {
    if (filesCache[fileId]) {
      filesCache[fileId].content = content;
    }

    pendingContentByFile[fileId] = { filePath, content };

    // Fast path for same-browser sandbox tabs
    if (!isFirebaseConnected) {
      sandboxSendUpdate({
        type: 'FILE_CONTENT_CHANGE',
        senderId: myUser.id,
        fileId: fileId,
        filePath: filePath,
        content: content
      });
      return;
    }

    clearTimeout(contentSyncTimer);
    contentSyncTimer = setTimeout(() => {
      Object.keys(pendingContentByFile).forEach(flushContentToBackend);
    }, CONTENT_SYNC_MS);
  }

  // Update active file, cursor, and selection for presence
  function updateCursor(activeFileId, lineNumber, column) {
    myUser.activeFile = activeFileId;
    myUser.cursor = { lineNumber, column };

    if (isFirebaseConnected && firestoreDb) {
      updateUserPresence();
    } else {
      usersCache[myUser.id] = { ...myUser };
      if (callbacks.onUsersChanged) callbacks.onUsersChanged(Object.values(usersCache));
      sandboxSendUpdate({
        type: 'USER_HEARTBEAT',
        user: { ...myUser }
      });
    }
  }

  function updateSelection(activeFileId, sel) {
    myUser.activeFile = activeFileId;
    if (!sel || sel.isEmpty()) {
      myUser.selection = null;
    } else {
      myUser.selection = {
        startLine: sel.startLineNumber,
        startColumn: sel.startColumn,
        endLine: sel.endLineNumber,
        endColumn: sel.endColumn
      };
      myUser.cursor = {
        lineNumber: sel.positionLineNumber,
        column: sel.positionColumn
      };
    }

    if (isFirebaseConnected && firestoreDb) {
      updateUserPresence();
    } else {
      usersCache[myUser.id] = { ...myUser };
      if (callbacks.onUsersChanged) callbacks.onUsersChanged(Object.values(usersCache));
      sandboxSendUpdate({ type: 'USER_HEARTBEAT', user: { ...myUser } });
    }
  }

  // Create workspace file / directory (returns file id for opening)
  function createWorkspaceNode(name, isFolder, parentDirId) {
    if (myUser.role === 'viewer') {
      showToast('Request edit access to create files.', 'error');
      return null;
    }
    if (filesCache[fileId]) {
      showToast('A file or folder with that name already exists.', 'error');
      return null;
    }

    const parentPath = parentDirId && filesCache[parentDirId] ? filesCache[parentDirId].path + '/' : '';
    const nodePath = parentPath + name;
    const fileId = nodePath.replace(/[^a-zA-Z0-9]/g, '_');

    const newNode = {
      path: nodePath,
      name: name,
      isDir: isFolder,
      content: isFolder ? null : `/* ${nodePath} */\n`,
      parent: parentDirId || null
    };

    if (isFirebaseConnected && firestoreDb) {
      firestoreDb.collection('rooms').doc(roomId)
        .collection('files').doc(fileId).set({
          ...newNode,
          updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        });
    } else {
      filesCache[fileId] = newNode;
      if (callbacks.onFilesChanged) callbacks.onFilesChanged(filesCache);
      sandboxSendUpdate({
        type: 'FILE_TREE_CHANGE',
        files: filesCache
      });
    }
    return isFolder ? null : fileId;
  }

  // Delete node from workspace
  function deleteWorkspaceNode(fileId) {
    if (isFirebaseConnected && firestoreDb) {
      firestoreDb.collection('rooms').doc(roomId)
        .collection('files').doc(fileId).delete();
      
      // Delete children if it was a folder
      const prefix = filesCache[fileId].path + '/';
      Object.keys(filesCache).forEach(k => {
        if (filesCache[k].path.startsWith(prefix)) {
          firestoreDb.collection('rooms').doc(roomId)
            .collection('files').doc(k).delete();
        }
      });
    } else {
      const prefix = filesCache[fileId].path + '/';
      delete filesCache[fileId];
      // Filter out children
      Object.keys(filesCache).forEach(k => {
        if (filesCache[k].path.startsWith(prefix)) {
          delete filesCache[k];
        }
      });
      if (callbacks.onFilesChanged) callbacks.onFilesChanged(filesCache);
      sandboxSendUpdate({
        type: 'FILE_TREE_CHANGE',
        files: filesCache
      });
    }
  }

  // Rename node in workspace
  function renameWorkspaceNode(fileId, newName) {
    const node = filesCache[fileId];
    if (!node) return;

    const oldPath = node.path;
    const segments = oldPath.split('/');
    segments[segments.length - 1] = newName;
    const newPath = segments.join('/');
    const newFileId = newPath.replace(/[^a-zA-Z0-9]/g, '_');

    if (isFirebaseConnected && firestoreDb) {
      // In Firestore, we copy the document to a new ID and delete the old one
      const roomRef = firestoreDb.collection('rooms').doc(roomId);
      roomRef.collection('files').doc(fileId).get().then(doc => {
        if (doc.exists) {
          const data = doc.data();
          data.name = newName;
          data.path = newPath;
          
          const batch = firestoreDb.batch();
          batch.set(roomRef.collection('files').doc(newFileId), data);
          batch.delete(roomRef.collection('files').doc(fileId));
          
          // Also need to rename children path recursively
          if (node.isDir) {
            const prefix = oldPath + '/';
            Object.keys(filesCache).forEach(k => {
              if (filesCache[k].path.startsWith(prefix)) {
                const subNode = filesCache[k];
                const subNewPath = subNode.path.replace(oldPath, newPath);
                const subNewId = subNewPath.replace(/[^a-zA-Z0-9]/g, '_');
                
                batch.set(roomRef.collection('files').doc(subNewId), {
                  ...subNode,
                  path: subNewPath
                });
                batch.delete(roomRef.collection('files').doc(k));
              }
            });
          }
          batch.commit();
        }
      });
    } else {
      // Sandbox mode rename
      const oldNode = filesCache[fileId];
      delete filesCache[fileId];
      
      oldNode.name = newName;
      oldNode.path = newPath;
      filesCache[newFileId] = oldNode;

      if (node.isDir) {
        const prefix = oldPath + '/';
        Object.keys(filesCache).forEach(k => {
          if (filesCache[k].path.startsWith(prefix)) {
            const sub = filesCache[k];
            delete filesCache[k];
            
            sub.path = sub.path.replace(oldPath, newPath);
            const subNewId = sub.path.replace(/[^a-zA-Z0-9]/g, '_');
            filesCache[subNewId] = sub;
          }
        });
      }

      if (callbacks.onFilesChanged) callbacks.onFilesChanged(filesCache);
      sandboxSendUpdate({
        type: 'FILE_TREE_CHANGE',
        files: filesCache
      });
    }
  }

  // Send a new room-chat message
  function sendChatMessage(text) {
    const chatMsg = {
      id: 'msg_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
      senderId: myUser.id,
      senderName: myUser.name,
      senderColor: myUser.color,
      text: text,
      timestamp: Date.now(),
      clientTimestamp: Date.now()
    };

    if (isFirebaseConnected && firestoreDb) {
      if (callbacks.onChatMessage) {
        callbacks.onChatMessage({ ...chatMsg, id: 'local-' + chatMsg.clientTimestamp });
      }
      firestoreDb.collection('rooms').doc(roomId)
        .collection('chat').add({
          senderId: chatMsg.senderId,
          senderName: chatMsg.senderName,
          senderColor: chatMsg.senderColor,
          text: chatMsg.text,
          clientTimestamp: chatMsg.clientTimestamp,
          timestamp: firebase.firestore.FieldValue.serverTimestamp()
        }).catch(err => console.warn("Failed posting firestore chat:", err));
    } else {
      if (callbacks.onChatMessage) {
        callbacks.onChatMessage(chatMsg);
      }
      sandboxSendUpdate({
        type: 'CHAT_MSG',
        chat: chatMsg
      });
    }
  }

  function canManagePermissions() {
    return myUser.role === 'owner' || myUser.role === 'editor';
  }

  // Edit user profile details
  function updateMyProfile(name, color) {
    myUser.name = name;
    myUser.color = color;
    localStorage.setItem(STORAGE_KEYS.USER_PROFILE, JSON.stringify({ name, color }));
    
    const display = document.getElementById('usernameDisplay');
    const avatar = document.getElementById('userAvatar');
    if (display) display.textContent = name;
    if (avatar) {
      avatar.textContent = name.substring(0, 2).toUpperCase();
      avatar.style.backgroundColor = color;
    }

    if (isFirebaseConnected && firestoreDb) {
      updateUserPresence();
    } else {
      usersCache[myUser.id] = { ...myUser };
      if (callbacks.onUsersChanged) callbacks.onUsersChanged(Object.values(usersCache));
      sandboxSendUpdate({
        type: 'USER_HEARTBEAT',
        user: { ...myUser }
      });
    }
  }

  // Access request alerts helper
  const requestsSeen = new Set();
  function handleAccessRequestToast(requestingUser) {
    if (requestsSeen.has(requestingUser.id + '_' + requestingUser.requestingAccess)) return;
    if (!requestingUser.requestingAccess) return;
    
    requestsSeen.add(requestingUser.id + '_' + requestingUser.requestingAccess);
    
    // Trigger toast notification with approve/deny action
    showToast(`${requestingUser.name} is requesting Edit Access.`, 'info');
    
    // We can also post a chat message or let user approve/deny in sharing panel.
    // For convenience, we will push a system notification message to chat!
    sendChatMessage(`SYS:REQ_ACCESS:${requestingUser.id}:${requestingUser.name}`);
  }

  // Request Access (Viewer method)
  function requestEditAccess() {
    myUser.requestingAccess = true;
    if (isFirebaseConnected && firestoreDb) {
      updateUserPresence();
    } else {
      usersCache[myUser.id] = { ...myUser };
      if (callbacks.onUsersChanged) callbacks.onUsersChanged(Object.values(usersCache));
      sandboxSendUpdate({
        type: 'USER_HEARTBEAT',
        user: { ...myUser }
      });
    }
  }

  function denyEditAccess(targetUserId) {
    if (isFirebaseConnected && firestoreDb) {
      firestoreDb.collection('rooms').doc(roomId)
        .collection('users').doc(targetUserId).update({
          requestingAccess: false
        }).catch(e => console.warn("Failed denying access:", e));
    } else if (usersCache[targetUserId]) {
      usersCache[targetUserId].requestingAccess = false;
      sandboxSendUpdate({ type: 'USER_HEARTBEAT', user: usersCache[targetUserId] });
      if (callbacks.onUsersChanged) callbacks.onUsersChanged(Object.values(usersCache));
    }
    showToast('Edit request declined.', 'info');
  }

  // Grant Access (Owner or Editor — editors cannot assign owner)
  function grantEditAccess(targetUserId, newRole = 'editor') {
    if (!canManagePermissions()) {
      showToast('You do not have permission to change roles.', 'error');
      return;
    }
    if (myUser.role === 'editor' && newRole === 'owner') {
      showToast('Only the room owner can transfer ownership.', 'error');
      return;
    }
    if (targetUserId === myUser.id && newRole === 'owner' && myUser.role !== 'owner') {
      showToast('Only the current owner can take ownership.', 'error');
      return;
    }

    if (isFirebaseConnected && firestoreDb) {
      firestoreDb.collection('rooms').doc(roomId)
        .collection('users').doc(targetUserId).update({
          role: newRole,
          requestingAccess: false
        }).catch(e => console.warn("Failed updating user role:", e));
      if (targetUserId === myUser.id) {
        myUser.role = newRole;
        myUser.requestingAccess = false;
        if (window.handleLocalRoleUpdate) window.handleLocalRoleUpdate(newRole);
      }
    } else {
      if (usersCache[targetUserId]) {
        usersCache[targetUserId].role = newRole;
        usersCache[targetUserId].requestingAccess = false;
        
        if (callbacks.onUsersChanged) callbacks.onUsersChanged(Object.values(usersCache));
        
        sandboxSendUpdate({
          type: 'USER_HEARTBEAT',
          user: usersCache[targetUserId]
        });
        
        if (targetUserId === myUser.id) {
          myUser.role = newRole;
          myUser.requestingAccess = false;
          if (window.handleLocalRoleUpdate) {
            window.handleLocalRoleUpdate(newRole);
          }
        }
      }
    }
    showToast(`Access updated for collaborator.`, 'success');
  }

  function setPresenting(flag) {
    myUser.isPresenting = !!flag;
    if (isFirebaseConnected && firestoreDb) {
      updateUserPresence();
    } else {
      usersCache[myUser.id] = { ...myUser };
      sandboxSendUpdate({ type: 'USER_HEARTBEAT', user: { ...myUser } });
      if (callbacks.onUsersChanged) callbacks.onUsersChanged(Object.values(usersCache));
    }
  }

  // Firebase Auth callback handler
  function handleAuthStateChanged(firebaseUser) {
    const authWidget = document.getElementById('authWidget');
    const profileMenu = document.getElementById('userProfileMenu');
    
    if (firebaseUser) {
      if (authWidget) authWidget.classList.add('hidden');
      if (profileMenu) profileMenu.classList.remove('hidden');
      
      const emailPrefix = firebaseUser.email.split('@')[0];
      const displayName = firebaseUser.displayName || emailPrefix;
      
      updateMyProfile(displayName, myUser.color);
    } else {
      if (authWidget) authWidget.classList.remove('hidden');
      if (profileMenu) profileMenu.classList.add('hidden');
      
      // Reset guest details
      updateMyProfile('Guest_' + myUser.id.substring(5, 9), myUser.color);
    }
  }

  return {
    connect,
    registerCallback,
    updateFileContent,
    flushAllPendingContent,
    updateCursor,
    updateSelection,
    createWorkspaceNode,
    deleteWorkspaceNode,
    renameWorkspaceNode,
    sendChatMessage,
    updateMyProfile,
    requestEditAccess,
    grantEditAccess,
    denyEditAccess,
    canManagePermissions,
    setPresenting,
    handleAuthStateChanged,
    getMyUserId: () => myUser.id,
    getMyProfile: () => myUser,
    getRoomId: () => roomId,
    getUsersCache: () => usersCache,
    getFilesCache: () => filesCache
  };
})();
