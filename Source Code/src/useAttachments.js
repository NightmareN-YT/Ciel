import { useEffect, useState } from 'react';
import { api } from './api.js';
import { readAttachment } from './attach.js';

// Files and images attached to the message being written: picking, drag and drop, paste.
export function useAttachments({ model, ctx, agent }) {
  const [atts, setAtts] = useState([]);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');
  const [caps, setCaps] = useState(null); // model capabilities, e.g. ['completion','vision']

  // Does the selected model accept images?
  useEffect(() => {
    let on = true;
    setCaps(null);
    if (model) api.show(model).then((d) => on && setCaps(d?.capabilities || null));
    return () => { on = false; };
  }, [model]);
  const canSee = caps ? caps.includes('vision') : true; // unknown -> allow

  async function addFiles(list) {
    setError('');
    for (const f of Array.from(list)) {
      try {
        if (f.type.startsWith('image/') && !canSee) throw new Error(`${model} can't read images. Choose a model with vision.`);
        const a = await readAttachment(f, ctx, { agent });
        setAtts((x) => [...x, a]);
      } catch (e) {
        setError(`${f.name || 'Image'}: ${e.message}`);
      }
    }
  }

  // spread onto the element that accepts drops
  const dropProps = {
    onDragOver: (e) => { e.preventDefault(); setDragging(true); },
    onDragLeave: (e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDragging(false); },
    onDrop: (e) => { e.preventDefault(); setDragging(false); addFiles(e.dataTransfer.files); },
  };

  return { agent, atts, setAtts, clear: () => setAtts([]), addFiles, dragging, dropProps, canSee, error, clearError: () => setError('') };
}
