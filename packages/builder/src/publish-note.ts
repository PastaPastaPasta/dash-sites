export interface PublishNote {
  working(name: string, text: string, step?: { done: number; total: number }): void;
  published(name: string, url: string, more: string): void;
  /** The site being built is no longer the one published: publishing it is the next step again. */
  edited(): void;
  stopped(title: string, reason: string): void;
  clear(): void;
}

/**
 * The latest publish, shown on the page while the publishing sheet is closed, until it is dismissed.
 * The stylesheet hides it while the sheet is open. `review` is the page's next step only when no
 * publish is running and none has just gone live.
 */
export function mountPublishNote(note: HTMLElement, review: HTMLElement, account: HTMLElement, openDetails: () => void): PublishNote {
  const part = <T extends HTMLElement>(name: string): T => note.querySelector<T>(`.note-${name}`) as T;
  const progress = part<HTMLProgressElement>('progress');
  const link = part<HTMLAnchorElement>('link');
  const dismiss = part('dismiss');
  // A live region says again whatever is written to it, changed or not.
  const write = (name: string, text: string): void => {
    if (part(name).textContent !== text) part(name).textContent = text;
  };
  const show = (state: 'working' | 'published' | 'stopped', title: string, text: string): void => {
    write('title', title);
    write('text', text);
    progress.hidden = state !== 'working';
    if (progress.hidden) progress.removeAttribute('value');
    link.hidden = state !== 'published';
    dismiss.hidden = state === 'working';
    review.classList.toggle('second', state !== 'stopped');
    note.hidden = false;
  };
  /** Opening the site is the next step until it changes; then publishing it again is. */
  const openIsNext = (next: boolean): void => {
    link.classList.toggle('hero-primary', next);
    link.classList.toggle('second', !next);
  };
  const clear = (): void => {
    note.hidden = true;
    progress.removeAttribute('value');
    review.classList.remove('second');
  };
  part('details').addEventListener('click', openDetails);
  dismiss.addEventListener('click', () => {
    clear();
    (review.getClientRects().length > 0 ? review : account).focus({ preventScroll: true });
  });
  return {
    working(name, text, step) {
      if (step) {
        progress.max = step.total;
        progress.value = step.done;
      }
      show('working', `Publishing ${name}.dash`, text);
    },
    published(name, url, more) {
      link.href = url;
      openIsNext(true);
      show('published', `${name}.dash is published`, `The site shows the change within about a minute.${more}`);
    },
    stopped: (title, reason) => show('stopped', title, reason.charAt(0).toUpperCase() + reason.slice(1)),
    edited() {
      openIsNext(false);
      review.classList.remove('second');
    },
    clear,
  };
}
