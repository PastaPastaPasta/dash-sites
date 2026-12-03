import { useSyncExternalStore } from 'react';
import { createUsePuck } from '@puckeditor/core';
import type { BlockProps } from '../page/model.js';
import { currentPublished, onPublishedChange, pollOfBlock } from '../page/social.js';

const usePuck = createUsePuck();

/** One line beside a poll's fields: a poll on Platform never changes, so editing it makes another. */
export function PollNote() {
  const selected = usePuck((state) => state.selectedItem);
  const published = useSyncExternalStore(onPublishedChange, currentPublished);
  const poll = selected?.type === 'poll' ? pollOfBlock(selected.props as BlockProps<'poll'>) : undefined;
  const text = poll && published?.polls.has(poll.slug)
    ? 'This poll is published and cannot change: editing its question, an option or the last day makes a new poll, whose votes start at zero.'
    : 'This poll opens when you publish. After that it cannot change: editing it then makes a new poll.';
  return <p className="ed-note">{text}</p>;
}

export function DayField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <label className="ed-size">
      <span>Last day to vote (optional)</span>
      <input type="date" value={value} onChange={(event) => onChange(event.target.value)} />
      <small className="ed-note">Votes close at the end of that day, UTC. Leave it empty to keep the poll open.</small>
    </label>
  );
}
