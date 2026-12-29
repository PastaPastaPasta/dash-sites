export interface PublishNote {
  working(name: string, text: string, step?: { done: number; total: number }): void;
  published(name: string, url: string): void;
  stopped(title: string, reason: string): void;
  clear(): void;
}

/**
 * The latest publish, shown on the page while the publishing sheet is closed, until it is dismissed.
 * The stylesheet hides it while the sheet is open. `review` is the page's next step only when no
 * publish is running and none has just gone live.
 */
export function mountPublishNote(note: HTMLElement, review: HTMLElement, openDetails: () => void): PublishNote {
  const part = <T extends HTMLElement>(name: string): T => note.querySelector<T>(`.note-${name}`) as T;
  const progress = part<HTMLProgressElement>('progress');
  const link = part<HTMLAnchorElement>('link');
  const dismiss = part('dismiss');
  const show = (state: 'working' | 'published' | 'stopped', title: string, text: string): void => {
    part('title').textContent = title;
    part('text').textContent = text;
    progress.hidden = state !== 'working';
    link.hidden = state !== 'published';
    dismiss.hidden = state === 'working';
    review.classList.toggle('second', state !== 'stopped');
    note.hidden = false;
  };
  const clear = (): void => {
    note.hidden = true;
    progress.removeAttribute('value');
    review.classList.remove('second');
  };
  part('details').addEventListener('click', openDetails);
  dismiss.addEventListener('click', () => {
    clear();
    review.focus({ preventScroll: true });
  });
  return {
    working(name, text, step) {
      if (step) {
        progress.max = step.total;
        progress.value = step.done;
      }
      show('working', `Publishing ${name}.dash`, text);
    },
    published(name, url) {
      link.href = url;
      show('published', `${name}.dash is published`, 'The site shows the change within about a minute.');
    },
    stopped: (title, reason) => show('stopped', title, reason.charAt(0).toUpperCase() + reason.slice(1)),
    clear,
  };
}
