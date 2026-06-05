/* ==========================================================================
   CodeSync Collaborative Sync Engine
   Google Docs–style incremental edits for Monaco
   ========================================================================== */

const CodeSyncSync = (() => {
  /** @type {Map<string, string>} */
  const remoteDecorationIds = new Map();

  /**
   * Compute minimal Monaco edit(s) from old → new text (single replace region).
   */
  function computeEdits(model, newText) {
    const oldText = model.getValue();
    if (oldText === newText) return [];

    let start = 0;
    const minLen = Math.min(oldText.length, newText.length);
    while (start < minLen && oldText[start] === newText[start]) start++;

    let endOld = oldText.length;
    let endNew = newText.length;
    while (endOld > start && endNew > start && oldText[endOld - 1] === newText[endNew - 1]) {
      endOld--;
      endNew--;
    }

    const startPos = model.getPositionAt(start);
    const endPos = model.getPositionAt(endOld);

    return [{
      range: new monaco.Range(
        startPos.lineNumber,
        startPos.column,
        endPos.lineNumber,
        endPos.column
      ),
      text: newText.substring(start, endNew),
      forceMoveMarkers: true
    }];
  }

  /**
   * Apply remote content without resetting cursor when possible.
   */
  function applyRemoteContent(editor, newContent) {
    if (!editor) return;
    const model = editor.getModel();
    if (!model || model.getValue() === newContent) return;

    const position = editor.getPosition();
    const selections = editor.getSelections();
    const scrollTop = editor.getScrollTop();

    editor.isApplyingRemoteChange = true;
    const edits = computeEdits(model, newContent);
    if (edits.length) {
      editor.executeEdits('remote-sync', edits);
    }
    editor.isApplyingRemoteChange = false;

    if (position) {
      const lineCount = model.getLineCount();
      const safeLine = Math.min(position.lineNumber, lineCount);
      const maxCol = model.getLineMaxColumn(safeLine);
      editor.setPosition({
        lineNumber: safeLine,
        column: Math.min(position.column, maxCol)
      });
    }
    if (selections && selections.length) {
      editor.setSelections(selections);
    }
    editor.setScrollTop(scrollTop);
  }

  /**
   * Remote user selection highlights (Google Docs–style colored ranges).
   */
  function updateRemoteSelectionDecorations(editor, users, activeFileId, myUserId) {
    if (!editor) return;
    const model = editor.getModel();
    if (!model) return;

    users.forEach(user => {
      const ownerKey = `remote-sel-${user.id}`;
      const oldIds = remoteDecorationIds.get(ownerKey) || [];

      if (
        user.id === myUserId ||
        user.activeFile !== activeFileId ||
        !user.selection ||
        !user.selection.startLine
      ) {
        if (oldIds.length) {
          model.deltaDecorations(oldIds, []);
          remoteDecorationIds.set(ownerKey, []);
        }
        return;
      }

      const { startLine, startColumn, endLine, endColumn } = user.selection;
      const decorations = [{
        range: new monaco.Range(startLine, startColumn, endLine, endColumn),
        options: {
          className: 'remote-selection-highlight',
          inlineClassName: 'remote-selection-inline',
          hoverMessage: { value: `${user.name} is editing here` },
          stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges
        }
      }];

      if (user.cursor && user.cursor.lineNumber) {
        decorations.push({
          range: new monaco.Range(
            user.cursor.lineNumber,
            user.cursor.column,
            user.cursor.lineNumber,
            user.cursor.column
          ),
          options: {
            className: 'remote-cursor-line',
            beforeContentClassName: 'remote-cursor-widget',
            stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges
          }
        });
      }

      const newIds = model.deltaDecorations(oldIds, decorations);
      remoteDecorationIds.set(ownerKey, newIds);
    });
  }

  function clearAllRemoteDecorations(editor) {
    if (!editor) return;
    const model = editor.getModel();
    if (!model) return;
    remoteDecorationIds.forEach((ids, key) => {
      if (ids.length) model.deltaDecorations(ids, []);
      remoteDecorationIds.set(key, []);
    });
  }

  return {
    computeEdits,
    applyRemoteContent,
    updateRemoteSelectionDecorations,
    clearAllRemoteDecorations
  };
})();
