/* ==========================================================================
   CodeSync WebRTC Mesh Calling & Screensharing Coordinator
   ========================================================================== */

const CodeSyncWebRTC = (() => {
  let localStream = null;
  let localDisplayStream = null;
  let inCall = false;
  
  // Storage for active Peer Connections: { [remoteUserId]: RTCPeerConnection }
  const peerConnections = {};
  
  // ICE Server configuration (Public STUN servers)
  const rtcConfig = {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun2.l.google.com:19302' }
    ]
  };

  // State indicators
  let micEnabled = true;
  let camEnabled = true;
  
  // Dynamic WebRTC listeners in Firestore
  let firebaseSignalingUnsubs = [];

  // Initialize WebRTC module listeners
  function init() {
    setupUIEventListeners();
  }

  function setupUIEventListeners() {
    const btnJoin = document.getElementById('btnJoinCall');
    const btnLeave = document.getElementById('btnLeaveCall');
    const btnMic = document.getElementById('btnToggleMic');
    const btnCam = document.getElementById('btnToggleCam');
    const btnShare = document.getElementById('btnShareScreen');
    
    if (btnJoin) btnJoin.addEventListener('click', joinCall);
    if (btnLeave) btnLeave.addEventListener('click', leaveCall);
    if (btnMic) btnMic.addEventListener('click', toggleMic);
    if (btnCam) btnCam.addEventListener('click', toggleCam);
    if (btnShare) btnShare.addEventListener('click', toggleScreenShare);
  }

  // ==========================================================================
  // CALL JOIN & LEAVE CONTROL
  // ==========================================================================
  async function joinCall() {
    if (inCall) return;
    
    try {
      // 1. Capture camera & microphone stream
      localStream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: true
      });
      
      const localVid = document.getElementById('localVideo');
      if (localVid) localVid.srcObject = localStream;
      
      inCall = true;
      
      // Toggle UI buttons
      document.getElementById('btnJoinCall').classList.add('hidden');
      document.getElementById('btnLeaveCall').classList.remove('hidden');
      document.getElementById('mediaToggles').classList.remove('hidden');
      
      showToast('Joined room voice/video call.', 'success');

      // 2. Setup signaling channels
      if (isFirebaseConnected && firestoreDb) {
        setupFirebaseSignaling();
      } else {
        setupSandboxSignaling();
      }

      // 3. Initiate connections to existing users
      const users = CodeSyncCollab.getUsersCache();
      const myId = CodeSyncCollab.getMyUserId();
      
      Object.keys(users).forEach(userId => {
        if (userId !== myId) {
          initiatePeerConnection(userId, true); // We are the initiator/offerer
        }
      });
      
    } catch (err) {
      console.error('Failed to get media devices:', err);
      showToast('Could not access microphone/camera. Check permissions.', 'error');
    }
  }

  function leaveCall() {
    if (!inCall) return;
    
    // Stop all local tracks
    if (localStream) {
      localStream.getTracks().forEach(track => track.stop());
      localStream = null;
    }
    if (localDisplayStream) {
      stopLocalScreenShare();
    }
    
    const localVid = document.getElementById('localVideo');
    if (localVid) localVid.srcObject = null;
    
    // Terminate all peer connections
    Object.keys(peerConnections).forEach(userId => {
      closeConnectionWith(userId);
    });

    // Cleanup signaling subscriptions
    if (isFirebaseConnected && firestoreDb) {
      cleanupFirebaseSignalingDocs();
    }

    inCall = false;
    
    // UI toggles
    document.getElementById('btnJoinCall').classList.remove('hidden');
    document.getElementById('btnLeaveCall').classList.add('hidden');
    document.getElementById('mediaToggles').classList.add('hidden');
    
    // Clear video grid (except local video)
    const grid = document.getElementById('videoGrid');
    const remoteContainers = grid.querySelectorAll('.video-container:not(.local)');
    remoteContainers.forEach(el => el.remove());

    showToast('Left room voice/video call.', 'info');
  }

  function closeConnectionWith(userId) {
    if (peerConnections[userId]) {
      peerConnections[userId].close();
      delete peerConnections[userId];
    }
    const container = document.getElementById(`video-${userId}`);
    if (container) container.remove();
  }

  // ==========================================================================
  // MEDIA TOGGLES
  // ==========================================================================
  function toggleMic() {
    if (!localStream) return;
    micEnabled = !micEnabled;
    localStream.getAudioTracks().forEach(track => track.enabled = micEnabled);
    
    const btn = document.getElementById('btnToggleMic');
    if (micEnabled) {
      btn.classList.remove('btn-danger');
      btn.classList.add('btn-secondary');
      btn.innerHTML = '<i data-lucide="mic"></i>';
    } else {
      btn.classList.remove('btn-secondary');
      btn.classList.add('btn-danger');
      btn.innerHTML = '<i data-lucide="mic-off"></i>';
    }
    lucide.createIcons();
  }

  function toggleCam() {
    if (!localStream) return;
    camEnabled = !camEnabled;
    localStream.getVideoTracks().forEach(track => track.enabled = camEnabled);
    
    const btn = document.getElementById('btnToggleCam');
    if (camEnabled) {
      btn.classList.remove('btn-danger');
      btn.classList.add('btn-secondary');
      btn.innerHTML = '<i data-lucide="video"></i>';
    } else {
      btn.classList.remove('btn-secondary');
      btn.classList.add('btn-danger');
      btn.innerHTML = '<i data-lucide="video-off"></i>';
    }
    lucide.createIcons();
  }

  // ==========================================================================
  // SCREEN SHARING CONTROLS
  // ==========================================================================
  async function toggleScreenShare() {
    if (localDisplayStream) {
      stopLocalScreenShare();
      return;
    }

    try {
      // 1. Capture screen media
      localDisplayStream = await navigator.mediaDevices.getDisplayMedia({
        video: { cursor: "always" },
        audio: false
      });

      // 2. Render screenshare stream locally on preview right side
      const remoteContainer = document.getElementById('remoteScreenshareContainer');
      const remoteVideo = document.getElementById('remoteScreenshareVideo');
      const placeholder = document.getElementById('noScreenshareMsg');
      
      placeholder.classList.add('hidden');
      remoteContainer.classList.remove('hidden');
      remoteVideo.srcObject = localDisplayStream;
      
      // Select the Shared Screens preview tab automatically
      document.getElementById('tabScreenshareView').click();

      // Update Toolbar Screen share button styling
      const btnShare = document.getElementById('btnShareScreen');
      btnShare.classList.remove('btn-secondary');
      btnShare.classList.add('btn-danger');
      btnShare.querySelector('span').textContent = 'Stop Sharing';

      // 3. Broadcast screenshare to other peers
      // In a mesh, we publish a screenshare stream or add a new track
      // To keep it simple, we replace our active video track in the peer connection with the screenshare track!
      // This immediately casts our screenshare to other users as our video output!
      const screenTrack = localDisplayStream.getVideoTracks()[0];
      
      Object.keys(peerConnections).forEach(userId => {
        const pc = peerConnections[userId];
        const senders = pc.getSenders();
        const videoSender = senders.find(s => s.track && s.track.kind === 'video');
        if (videoSender) {
          videoSender.replaceTrack(screenTrack);
        }
      });

      // Handle screen sharing stop clicked via native browser bar
      screenTrack.onended = () => {
        stopLocalScreenShare();
      };
      
      showToast('Screensharing started. Other developers will see your screen in their "Shared Screens" tab.', 'success');

      // Let peer UI know we are screensharing (can trigger automatic tab switching on their end)
      broadcastSystemSignaling({
        type: 'SCREENSHARE_START',
        senderId: CodeSyncCollab.getMyUserId()
      });

    } catch (err) {
      console.warn('Screensharing capture denied or failed:', err);
    }
  }

  function stopLocalScreenShare() {
    if (!localDisplayStream) return;
    
    localDisplayStream.getTracks().forEach(t => t.stop());
    localDisplayStream = null;

    // Put normal camera track back in active peer connections
    if (localStream) {
      const cameraTrack = localStream.getVideoTracks()[0];
      Object.keys(peerConnections).forEach(userId => {
        const pc = peerConnections[userId];
        const senders = pc.getSenders();
        const videoSender = senders.find(s => s.track && s.track.kind === 'video');
        if (videoSender && cameraTrack) {
          videoSender.replaceTrack(cameraTrack);
        }
      });
    }

    // Reset screenshare layout
    document.getElementById('remoteScreenshareContainer').classList.add('hidden');
    document.getElementById('noScreenshareMsg').classList.remove('hidden');
    document.getElementById('remoteScreenshareVideo').srcObject = null;

    // Reset toolbar button
    const btnShare = document.getElementById('btnShareScreen');
    btnShare.classList.remove('btn-danger');
    btnShare.classList.add('btn-secondary');
    btnShare.querySelector('span').textContent = 'Share Screen';

    // Return to code browser preview
    document.getElementById('tabIframeView').click();

    broadcastSystemSignaling({
      type: 'SCREENSHARE_STOP',
      senderId: CodeSyncCollab.getMyUserId()
    });
    
    showToast('Screensharing stopped.', 'info');
  }

  // ==========================================================================
  // PEER CONNECTION ROUTINE (MESH WEBRTC HANDSHAKE)
  // ==========================================================================
  function initiatePeerConnection(remoteUserId, isOfferer) {
    if (peerConnections[remoteUserId]) return;

    const pc = new RTCPeerConnection(rtcConfig);
    peerConnections[remoteUserId] = pc;

    // Add local tracks to connection
    if (localStream) {
      localStream.getTracks().forEach(track => {
        pc.addTrack(track, localStream);
      });
    }

    // Ice Candidate callback - send to remote peer
    pc.onicecandidate = (event) => {
      if (event.candidate) {
        sendSignalingMessage(remoteUserId, {
          type: 'ICE_CANDIDATE',
          candidate: event.candidate.toJSON()
        });
      }
    };

    // Remote stream callback - render remote video feed
    pc.ontrack = (event) => {
      const remoteStream = event.streams[0];
      renderRemoteTrack(remoteUserId, remoteStream);
    };

    // Connection changes handling
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed') {
        closeConnectionWith(remoteUserId);
      }
    };

    // If we are the offerer, create the offer description
    if (isOfferer) {
      pc.createOffer().then(offer => {
        return pc.setLocalDescription(offer);
      }).then(() => {
        sendSignalingMessage(remoteUserId, {
          type: 'SDP_OFFER',
          sdp: pc.localDescription.toJSON()
        });
      }).catch(err => console.error("WebRTC offer creation error:", err));
    }
  }

  // Render video stream in Sidebar grid
  function renderRemoteTrack(remoteUserId, stream) {
    let container = document.getElementById(`video-${remoteUserId}`);
    const users = CodeSyncCollab.getUsersCache();
    const user = users[remoteUserId] || { name: 'Developer', color: '#ff3b30' };

    if (!container) {
      container = document.createElement('div');
      container.className = 'video-container';
      container.id = `video-${remoteUserId}`;
      
      const video = document.createElement('video');
      video.autoplay = true;
      video.playsInline = true;
      
      const overlay = document.createElement('div');
      overlay.className = 'video-overlay';
      overlay.innerHTML = `
        <span style="color: ${user.color}; font-weight: bold">${user.name}</span>
        <i data-lucide="mic" class="mic-icon"></i>
      `;

      container.appendChild(video);
      container.appendChild(overlay);
      document.getElementById('videoGrid').appendChild(container);
      lucide.createIcons();
    }

    const videoEl = container.querySelector('video');
    
    // Check if the stream is currently being used as a screenshare stream or webcam stream
    // If the stream is screenshared, render it on the main Screenshare preview screen
    // Else render it on the sidebar video box
    videoEl.srcObject = stream;
  }

  // Handle incoming signaling messages
  async function handleIncomingSignaling(senderId, data) {
    if (!inCall) return;

    switch(data.type) {
      case 'SDP_OFFER':
        initiatePeerConnection(senderId, false); // We are the answerer
        const pc = peerConnections[senderId];
        await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        
        sendSignalingMessage(senderId, {
          type: 'SDP_ANSWER',
          sdp: pc.localDescription.toJSON()
        });
        break;

      case 'SDP_ANSWER':
        if (peerConnections[senderId]) {
          await peerConnections[senderId].setRemoteDescription(new RTCSessionDescription(data.sdp));
        }
        break;

      case 'ICE_CANDIDATE':
        if (peerConnections[senderId]) {
          try {
            await peerConnections[senderId].addIceCandidate(new RTCIceCandidate(data.candidate));
          } catch (e) {
            console.warn("Error adding Ice Candidate:", e);
          }
        }
        break;
    }
  }

  // ==========================================================================
  // SIGNALING CHANNELS - FIRESTORE VS LOCAL SIMULATED
  // ==========================================================================

  // Dispatch message to a specific user
  function sendSignalingMessage(targetUserId, payload) {
    const myId = CodeSyncCollab.getMyUserId();
    
    if (isFirebaseConnected && firestoreDb) {
      // Write to signaling collection
      firestoreDb.collection('rooms').doc(CodeSyncCollab.getRoomId())
        .collection('signaling').add({
          senderId: myId,
          receiverId: targetUserId,
          payload: payload,
          timestamp: firebase.firestore.FieldValue.serverTimestamp()
        });
    } else {
      // Local BroadcastChannel sync
      broadcastSystemSignaling({
        type: 'WEBRTC_SIGNAL',
        senderId: myId,
        receiverId: targetUserId,
        payload: payload
      });
    }
  }

  // Setup listeners for Firestore Signaling
  function setupFirebaseSignaling() {
    const myId = CodeSyncCollab.getMyUserId();
    const roomRef = firestoreDb.collection('rooms').doc(CodeSyncCollab.getRoomId());
    
    // Listen for signaling docs targeted at us
    const unsub = roomRef.collection('signaling')
      .where('receiverId', '==', myId)
      .onSnapshot(snapshot => {
        snapshot.docChanges().forEach(async change => {
          if (change.type === 'added') {
            const data = change.doc.data();
            await handleIncomingSignaling(data.senderId, data.payload);
            // Delete candidate once read to clean up db size
            change.doc.ref.delete();
          }
        });
      });
      
    firebaseSignalingUnsubs.push(unsub);

    // Listen for room wide system messages (screensharing starts/stops)
    const unsubSys = roomRef.collection('signaling')
      .where('receiverId', '==', 'ROOM')
      .onSnapshot(snapshot => {
        snapshot.docChanges().forEach(change => {
          if (change.type === 'added') {
            const data = change.doc.data();
            handleSystemSignal(data.senderId, data.payload);
            change.doc.ref.delete();
          }
        });
      });

    firebaseSignalingUnsubs.push(unsubSys);
  }

  function cleanupFirebaseSignalingDocs() {
    firebaseSignalingUnsubs.forEach(unsub => unsub());
    firebaseSignalingUnsubs = [];
  }

  // Setup listeners for Sandbox BroadcastChannel
  let sandboxUnsub = null;
  function setupSandboxSignaling() {
    const myId = CodeSyncCollab.getMyUserId();
    const channelName = `codesync-webrtc-${CodeSyncCollab.getRoomId()}`;
    const channel = new BroadcastChannel(channelName);

    channel.onmessage = async (event) => {
      const msg = event.data;
      if (!msg) return;

      if (msg.type === 'WEBRTC_SIGNAL' && msg.receiverId === myId) {
        await handleIncomingSignaling(msg.senderId, msg.payload);
      } else if (msg.type === 'SYS_SIGNAL') {
        handleSystemSignal(msg.senderId, msg.payload);
      }
    };

    sandboxUnsub = () => {
      channel.close();
    };
  }

  function broadcastSystemSignaling(payload) {
    const myId = CodeSyncCollab.getMyUserId();
    if (isFirebaseConnected && firestoreDb) {
      firestoreDb.collection('rooms').doc(CodeSyncCollab.getRoomId())
        .collection('signaling').add({
          senderId: myId,
          receiverId: 'ROOM',
          payload: payload,
          timestamp: firebase.firestore.FieldValue.serverTimestamp()
        });
    } else {
      const channelName = `codesync-webrtc-${CodeSyncCollab.getRoomId()}`;
      const channel = new BroadcastChannel(channelName);
      channel.postMessage({
        type: 'SYS_SIGNAL',
        senderId: myId,
        payload: payload
      });
      channel.close();
    }
  }

  // Handlers for room-wide visual signals (e.g. screenshare indicators)
  function handleSystemSignal(senderId, payload) {
    const users = CodeSyncCollab.getUsersCache();
    const user = users[senderId] || { name: 'A developer', color: '#00f0ff' };

    if (payload.type === 'SCREENSHARE_START') {
      showToast(`${user.name} started screensharing.`, 'info');
      // If we are in a call, we map their screenshare video stream to the screenshare tab
      const remoteContainer = document.getElementById('remoteScreenshareContainer');
      const remoteVideo = document.getElementById('remoteScreenshareVideo');
      const placeholder = document.getElementById('noScreenshareMsg');
      
      // Find remote stream track belonging to this peer connection
      const pc = peerConnections[senderId];
      if (pc) {
        const stream = pc.getRemoteStreams ? pc.getRemoteStreams()[0] : null;
        const receivers = pc.getReceivers();
        
        // Find video stream
        const trackReceiver = receivers.find(r => r.track && r.track.kind === 'video');
        if (trackReceiver && remoteVideo) {
          const mediaStream = new MediaStream([trackReceiver.track]);
          placeholder.classList.add('hidden');
          remoteContainer.classList.remove('hidden');
          remoteVideo.srcObject = mediaStream;
          
          // Focus screenshare panel
          document.getElementById('tabScreenshareView').click();
        }
      }
    } else if (payload.type === 'SCREENSHARE_STOP') {
      document.getElementById('remoteScreenshareContainer').classList.add('hidden');
      document.getElementById('noScreenshareMsg').classList.remove('hidden');
      document.getElementById('remoteScreenshareVideo').srcObject = null;
      document.getElementById('tabIframeView').click();
      showToast(`${user.name} stopped screensharing.`, 'info');
    }
  }

  // Export methods
  return {
    init,
    joinCall,
    leaveCall,
    closeConnectionWith
  };
})();
