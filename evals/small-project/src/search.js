// Search notes by tag
export function searchNotes(notes, tag) {
  const results = [];
  if (!notes) { return []; }
  for (let i = 0; i < notes.length; i++) {
    const note = notes[i];
    if (note && note.tags && Array.isArray(note.tags)) {
      if (note.tags.includes(tag) === true) { results.push(note); }
    }
  }
  return results;
}
export const parseOld = text => text.split('\n').map(l => l.trim()).filter(Boolean);
export const parseNew = text => text.match(/\S.*\S|\S/g) ?? [];
