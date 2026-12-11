import { newBlock, newPage, newPost, tidyPageModel, type Block, type BlockProps, type BlockType, type PageModel, type SiteSettings } from './model.js';
import type { Theme } from './theme.js';
import { socialReady } from './social.js';
import type { Network } from '@dash-sites/core';

export interface Template {
  id: string;
  category: 'Personal' | 'Business' | 'Publishing' | 'Community';
  name: string;
  /** What it is for, in one line. */
  about: string;
  /** Short labels shown on its card: what stands out in it. */
  marks: string[];
  /** The site, for a builder of `network`: blocks that need what the network lacks are left out. */
  build(network?: Network): PageModel;
}

const b = <T extends BlockType>(type: T, props: Partial<BlockProps<T>> = {}): Block => newBlock(type, props) as Block;
const p = (...paragraphs: string[]): string => paragraphs.map((text) => `<p>${text}</p>`).join('');
/** Blocks that only a network with comments, polls and signing in gets. */
const social = (network: Network | undefined, ...blocks: Block[]): Block[] => (network && socialReady(network) ? blocks : []);

function site(theme: Theme, settings: Partial<SiteSettings>, pages: ReturnType<typeof newPage>[], posts: ReturnType<typeof newPost>[] = []): PageModel {
  return tidyPageModel({ theme, site: settings, pages, posts });
}

export const TEMPLATES: Template[] = [
  {
    id: 'profile',
    category: 'Personal',
    name: 'Profile',
    about: 'One page with who you are and where to find you.',
    marks: ['1 page', 'Link buttons'],
    build: () =>
      site('auto', {}, [
        newPage('/', '', [
          b('header', { name: 'Maya Okafor', tagline: 'Illustrator and occasional muralist. I draw plants that do not exist yet.', align: 'center' }),
          b('links', {
            style: 'buttons',
            items: [
              { label: 'See my portfolio', url: 'https://example.com/portfolio' },
              { label: 'Commission a drawing', url: 'mailto:maya@example.com' },
              { label: 'Prints and stickers', url: 'https://example.com/shop' },
              { label: 'Newsletter, once a month', url: 'https://example.com/letter' },
            ],
          }),
          b('text', { body: p('Based in Lagos, working everywhere. I answer mail within a couple of days.') }),
          b('pay', { label: 'Buy me a coffee', note: 'Tips go straight to my wallet. No middleman.' }),
          b('footer', { text: 'This page is stored on Dash Platform and paid for once.' }),
        ]),
      ]),
  },
  {
    id: 'blog',
    category: 'Publishing',
    name: 'Journal',
    about: 'A blog with a front page, an archive that pages itself, and an about page.',
    marks: ['3 pages', 'Blog', 'Pagination'],
    build: (network) =>
      site(
        'paper',
        { title: 'Slow Notes', footer: 'Slow Notes is written by Tomas Riedel and stored on Dash Platform.' },
        [
          newPage('/', '', [
            b('header', { name: 'Slow Notes', tagline: 'Essays on tools, attention and making things that last. A new one most weeks.' }),
            b('posts', { title: 'Latest', show: 'latest', count: '3' }),
            b('button', { label: 'Read every post', url: '/blog', style: 'outline' }),
          ]),
          newPage('/blog', 'Blog', [b('heading', { text: 'Every post', sub: 'Newest first.' }), b('posts', { show: 'all', count: '6' })]),
          newPage('/about', 'About', [
            b('heading', { text: 'About' }),
            b('text', {
              body: p(
                'I am Tomas. I repair bicycles for a living and write in the evenings. This site has no tracking and no adverts.',
                'It is published on Dash Platform under my own name, so nobody can take it down but me. Storing it cost less than a coffee, once.',
              ),
            }),
            b('links', { items: [{ label: 'Write to me', url: 'mailto:tomas@example.com' }, { label: 'What I am reading', url: 'https://example.com/reading' }] }),
          ]),
        ],
        [
          newPost('the-case-for-boring-tools', 'The case for boring tools', [
            b('text', {
              body:
                p('Every workshop has a drawer of clever tools that were used twice. The spanner that fits everything fits nothing well.', 'The tools I reach for are the dull ones: a set of hex keys, a truing stand, a rag. They do one thing, and they are still here.') +
                '<h2>What boring buys you</h2>' +
                p('A boring tool has no update to wait for. You learn it once, and your hands keep the knowledge.'),
            }),
            b('quote', { text: 'Buy the tool you will still understand in ten years.', name: 'A sign over my bench' }),
            ...social(network, b('comments', { title: 'Comments' })),
          ], { date: '2026-11-24', summary: 'Why the dull spanner outlives the clever one.', tags: 'tools, craft' }),
          newPost('a-week-without-a-feed', 'A week without a feed', [
            b('text', { body: p('I turned every feed off for seven days. I expected to feel cut off. Mostly I felt early: for dinner, for sleep, for the things I had said I would do.', 'The news that mattered still found me. It always does.') }),
            ...social(network, b('comments', { title: 'Comments' })),
          ], { date: '2026-11-10', summary: 'Seven days of reading only what I went looking for.', tags: 'attention' }),
          newPost('why-this-site-lives-on-dash', 'Why this site lives on Dash', [
            b('text', {
              body: p('I have lost two blogs to hosts that closed. This one is stored on Dash Platform under a name I own. There is no monthly bill to forget and no account to be locked out of.', 'If you want one too, the builder is at dash.site/new.'),
            }),
            ...social(network, b('comments', { title: 'Comments' })),
          ], { date: '2026-10-28', summary: 'No host to close, no bill to forget.', tags: 'meta' }),
        ],
      ),
  },
  {
    id: 'product',
    category: 'Business',
    name: 'Launch',
    about: 'A landing page for a product or project, with features, numbers and questions.',
    marks: ['2 pages', 'Hero', 'Price list'],
    build: () =>
      site(
        'dash',
        { title: 'Lantern', footer: 'Lantern is made by a small team that answers its own mail.' },
        [
          newPage('/', '', [
            b('hero', {
              eyebrow: 'Now in open beta',
              title: 'Notes that find you when you need them',
              text: 'Lantern keeps what you write and brings it back at the right moment: before the meeting, at the shop, on the anniversary.',
              cta: 'Try it free',
              ctaUrl: 'https://example.com/start',
              more: 'See prices',
              moreUrl: '/pricing',
              look: 'accent',
            }),
            b('stats', { items: [{ value: '40k', label: 'people writing' }, { value: '2 s', label: 'to capture a note' }, { value: '0', label: 'adverts, ever' }] }),
            b('heading', { text: 'Built for the way you already think', sub: 'No folders to keep tidy. No system to learn.', align: 'center', anchor: 'more' }),
            b('cards', {
              style: 'boxed',
              items: [
                { image: '', title: 'Write anywhere', text: 'Phone, laptop or watch. A note is saved before you lift your thumb.', url: '' },
                { image: '', title: 'It comes back', text: 'Lantern learns when a note matters and shows it then, not three weeks later.', url: '' },
                { image: '', title: 'Yours to keep', text: 'Export everything as plain text at any time. No lock-in, no tricks.', url: '' },
              ],
            }),
            b('quote', { text: 'I stopped losing ideas in the shower. Well, most of them.', name: 'Priya S.', role: 'writes novels' }),
            b('faq', {
              items: [
                { q: 'Is there a free plan?', a: 'Yes. A thousand notes, on every device, for as long as you like.' },
                { q: 'Can I pay in Dash?', a: 'You can. Yearly plans paid in Dash get two months free.' },
                { q: 'What happens to my notes if you shut down?', a: 'You can export them at any time, and we have promised a year of notice.' },
              ],
            }),
            b('hero', { title: 'Start with one note', text: 'It takes less time than reading this sentence.', cta: 'Try it free', ctaUrl: 'https://example.com/start', look: 'tint' }),
          ]),
          newPage('/pricing', 'Pricing', [
            b('heading', { text: 'Simple prices', sub: 'Pay by card or in Dash.', align: 'center' }),
            b('prices', {
              items: [
                { name: 'Free', text: 'A thousand notes on every device', price: '0' },
                { name: 'Plus', text: 'Unlimited notes, reminders by place', price: '0.1 DASH a month' },
                { name: 'Team', text: 'Shared notebooks for up to twenty people', price: '0.8 DASH a month' },
              ],
            }),
            b('pay', { label: 'Pay for a year of Plus', amount: '1', note: 'Send the payment, then mail us the transaction and your account name.' }),
          ]),
        ],
      ),
  },
  {
    id: 'portfolio',
    category: 'Personal',
    name: 'Portfolio',
    about: 'Your work in a grid, a page about you, and a way to reach you.',
    marks: ['3 pages', 'Picture cards'],
    build: () =>
      site('ink', { title: 'Ines Varga', footer: 'Ines Varga, product designer. Available from March.' }, [
        newPage('/', 'Work', [
          b('hero', { eyebrow: 'Product designer', title: 'I design tools people keep open all day', text: 'Ten years of dashboards, editors and the occasional dishwasher interface.', cta: 'See how I work', ctaUrl: '/about', align: 'left' }),
          b('cards', {
            items: [
              { image: '', title: 'Ledger, a banking app', text: 'Rebuilt the payments flow. Support tickets about transfers fell by a third.', url: '' },
              { image: '', title: 'Fieldbook', text: 'An offline notebook for surveyors, designed in a van over two winters.', url: '' },
              { image: '', title: 'Tide, a calendar', text: 'A week view that finally fits on a phone.', url: '' },
              { image: '', title: 'Kettle firmware', text: 'Three buttons, one dial, no manual.', url: '' },
            ],
          }),
          b('quote', { text: 'Ines asks the question everyone else in the room was avoiding.', name: 'Jonas Meier', role: 'head of product at Ledger' }),
          b('button', { label: 'Work with me', url: '/contact', align: 'center' }),
        ]),
        newPage('/about', 'About', [
          b('split', { title: 'How I work', body: p('I start with the people who will use the thing, sit beside them for a week, and only then open a design tool.', 'I prototype in code when it matters and on paper when it does not.'), side: 'left' }),
          b('heading', { text: 'Where I have been' }),
          b('timeline', {
            items: [
              { when: '2022 to now', title: 'Independent', text: 'Design for small teams with hard problems.' },
              { when: '2018 to 2022', title: 'Ledger', text: 'Lead designer, payments.' },
              { when: '2015 to 2018', title: 'Studio Nord', text: 'Designer. Mostly hardware interfaces.' },
            ],
          }),
        ]),
        newPage('/contact', 'Contact', [
          b('heading', { text: 'Say hello', sub: 'I read everything and answer within two days.' }),
          b('links', { style: 'buttons', items: [{ label: 'ines@example.com', url: 'mailto:ines@example.com' }, { label: 'Book a call', url: 'https://example.com/call' }] }),
          b('pay', { label: 'Pay an invoice in Dash', note: 'Put the invoice number in your wallet note.' }),
        ]),
      ]),
  },
  {
    id: 'shop',
    category: 'Business',
    name: 'Small shop',
    about: 'What you sell, what it costs, and a Dash payment code to buy it.',
    marks: ['1 page', 'Price list', 'Pay with Dash'],
    build: () =>
      site('auto', { title: 'Hollow Oak Honey', accent: '#b45309', font: 'round', footer: 'Hollow Oak Honey. Bees kept by hand since 2011.' }, [
        newPage('/', '', [
          b('hero', { eyebrow: 'Raw honey, posted weekly', title: 'From forty hives on one hillside', text: 'Unheated, unblended, and gone by October most years.', cta: 'See what is in stock', ctaUrl: '#stock', look: 'tint' }),
          b('heading', { text: 'In stock now', anchor: 'stock' }),
          b('prices', {
            items: [
              { name: 'Spring blossom, 340 g', text: 'Light and floral. Sets quickly.', price: '0.12 DASH' },
              { name: 'Summer heather, 340 g', text: 'Dark, thick and a little smoky.', price: '0.15 DASH' },
              { name: 'Cut comb, 200 g', text: 'Straight from the frame.', price: '0.2 DASH' },
              { name: 'Beeswax candles, pair', text: 'Burn for about six hours each.', price: '0.1 DASH' },
            ],
          }),
          b('callout', { tone: 'tip', title: 'How to order', text: 'Pay with the code below, then send your address and what you would like to orders@example.com. Posted every Tuesday.' }),
          b('pay', { label: 'Pay Hollow Oak Honey', note: 'Any Dash wallet can scan this.' }),
          b('faq', {
            items: [
              { q: 'Do you post abroad?', a: 'Within Europe, yes. Postage is added to your order by mail before you pay.' },
              { q: 'My honey has set hard. Is it off?', a: 'No. Raw honey sets. Stand the jar in warm water and it loosens again.' },
            ],
          }),
        ]),
      ]),
  },
  {
    id: 'community',
    category: 'Community',
    name: 'Community',
    about: 'A home for a group or a project, with live numbers from the Dash network.',
    marks: ['2 pages', 'Live Dash data'],
    build: (network) =>
      site('night', { title: 'Northside Dash Meetup', footer: 'Run by volunteers. Not affiliated with anyone.' }, [
        newPage('/', '', [
          b('hero', { eyebrow: 'Every second Thursday', title: 'People who build on Dash, in one room', text: 'Short talks, long conversations, and somebody always brings a laptop with a problem.', cta: 'Come to the next one', ctaUrl: '/join' }),
          b('chain', { title: 'The network, right now' }),
          b('cards', {
            style: 'boxed',
            items: [
              { image: '', title: 'Talks', text: 'Fifteen minutes each. Show something you made, or something that broke.', url: '' },
              { image: '', title: 'Help desk', text: 'Stuck on an identity, a contract or a wallet? Bring it.', url: '' },
              { image: '', title: 'Newcomers', text: 'Never used Dash? Someone will set you up before the first talk ends.', url: '' },
            ],
          }),
          b('heading', { text: 'What we made together' }),
          b('links', { items: [{ label: 'A map of shops that take Dash nearby', url: 'https://example.com/map' }, { label: 'Our notes on running a node', url: 'https://example.com/notes' }, { label: 'Recordings of past talks', url: 'https://example.com/talks' }] }),
          ...social(network, b('heading', { text: 'Have your say' }), b('signin', { label: 'Sign in with Dash' }), b('poll', { question: 'What should the next meetup be about?', options: [{ label: 'Building on Dash Platform' }, { label: 'Running a masternode' }, { label: 'Paying with Dash in shops' }] })),
        ]),
        newPage('/join', 'Join', [
          b('heading', { text: 'Join us', sub: 'It is free, and you do not need to sign up.' }),
          b('timeline', { items: [{ when: '18:30', title: 'Doors', text: 'The back room of the Anchor, Mill Street.' }, { when: '19:00', title: 'Talks', text: 'Three of them, with questions.' }, { when: '20:00', title: 'Everything else', text: '' }] }),
          b('links', { style: 'buttons', items: [{ label: 'Offer a talk', url: 'mailto:hello@example.com' }, { label: 'Get the reminder by mail', url: 'https://example.com/list' }] }),
          b('pay', { label: 'Chip in for the room', note: 'The room costs us about 1 DASH a month.' }),
        ]),
      ]),
  },
  {
    id: 'docs',
    category: 'Publishing',
    name: 'Handbook',
    about: 'Documentation in a few pages, with code, notes and previous and next links.',
    marks: ['4 pages', 'Code', 'Menu'],
    build: () =>
      site('auto', { title: 'Parcel CLI' }, [
        newPage('/', 'Start here', [
          b('heading', { text: 'Parcel CLI', sub: 'Send files between machines from the command line. No account, no server of yours.' }),
          b('code', { code: 'curl -sSf https://example.com/install.sh | sh\nparcel send ./report.pdf', caption: 'Install it and send your first file.' }),
          b('cards', { style: 'boxed', items: [{ image: '', title: 'Install', text: 'One command on Linux, macOS and Windows.', url: '/install' }, { image: '', title: 'Use', text: 'Send, receive and resume.', url: '/usage' }, { image: '', title: 'Questions', text: 'What people ask first.', url: '/questions' }] }),
          b('pager'),
        ]),
        newPage('/install', 'Install', [
          b('heading', { text: 'Install' }),
          b('text', { body: p('Parcel is one file with no dependencies. Pick the line for your system.') }),
          b('code', { code: '# Linux and macOS\ncurl -sSf https://example.com/install.sh | sh\n\n# Windows\nwinget install parcel', caption: '' }),
          b('callout', { title: 'Behind a proxy?', text: 'Set HTTPS_PROXY before you run the installer.' }),
          b('pager'),
        ]),
        newPage('/usage', 'Use', [
          b('heading', { text: 'Use' }),
          b('text', { body: '<h3>Send</h3>' + p('Parcel prints a short code. Read it out, paste it, or scan it.') }),
          b('code', { code: 'parcel send ./holiday-photos/' }),
          b('text', { body: '<h3>Receive</h3>' + p('Type the code on the other machine. The transfer is encrypted end to end.') }),
          b('code', { code: 'parcel receive 7-quiet-otter' }),
          b('callout', { tone: 'warning', title: 'Codes work once', text: 'A code is spent as soon as a transfer starts. Run send again for a new one.' }),
          b('pager'),
        ]),
        newPage('/questions', 'Questions', [
          b('heading', { text: 'Questions' }),
          b('faq', { items: [{ q: 'Is there a size limit?', a: 'No. Transfers resume if the connection drops.' }, { q: 'Who can see my files?', a: 'Only the machine with the code. The relay passes encrypted bytes and keeps nothing.' }, { q: 'Does it work offline?', a: 'On the same network, yes: the two machines find each other directly.' }] }),
          b('pager'),
        ]),
      ]),
  },
  {
    id: 'event',
    category: 'Community',
    name: 'Event',
    about: 'One loud page for a conference, a meetup or a party: when, where, who.',
    marks: ['1 page', 'Schedule'],
    build: () =>
      site('signal', {}, [
        newPage('/', '', [
          b('hero', { eyebrow: '14 June 2027, Lisbon', title: 'Small Web Day', text: 'One day, one track, two hundred people who still make websites by hand.', cta: 'Get a ticket', ctaUrl: '#tickets', more: 'See the day', moreUrl: '#day', align: 'left' }),
          b('stats', { items: [{ value: '8', label: 'talks' }, { value: '200', label: 'seats' }, { value: '1', label: 'very long lunch' }] }),
          b('heading', { text: 'The day', anchor: 'day' }),
          b('timeline', {
            items: [
              { when: '09:30', title: 'Coffee and badges', text: '' },
              { when: '10:00', title: 'A website is a place', text: 'Opening talk by Rui Amaral.' },
              { when: '11:00', title: 'Hosting yourself, badly, on purpose', text: 'Kemi Adeyemi' },
              { when: '12:30', title: 'Lunch', text: 'In the courtyard. It runs long.' },
              { when: '14:30', title: 'Sites that outlive their makers', text: 'A panel on permanence.' },
              { when: '17:00', title: 'Show and tell', text: 'Five minutes each. Bring a URL.' },
            ],
          }),
          b('heading', { text: 'Tickets', anchor: 'tickets' }),
          b('prices', { items: [{ name: 'Day ticket', text: 'Talks, lunch and coffee', price: '1.2 DASH' }, { name: 'Student', text: 'Bring something that proves it', price: '0.5 DASH' }] }),
          b('pay', { label: 'Small Web Day ticket', amount: '1.2', note: 'Then mail your name and the transaction to tickets@example.com.' }),
          b('faq', { items: [{ q: 'Where is it?', a: 'Casa do Jardim, ten minutes on foot from Cais do Sodre.' }, { q: 'Will talks be recorded?', a: 'Yes, and published a month later.' }] }),
        ]),
      ]),
  },
  {
    id: 'cafe',
    category: 'Business',
    name: 'Cafe',
    about: 'A menu, opening hours and where to find you. For anything with a front door.',
    marks: ['2 pages', 'Menu', 'Hours'],
    build: () =>
      site('forest', { title: 'Fern & Flour', footer: 'Fern & Flour, 12 Canal Row. We take Dash at the counter.' }, [
        newPage('/', '', [
          b('hero', { eyebrow: 'Bakery and coffee, Canal Row', title: 'Bread at seven, gone by noon', text: 'Sourdough, buns and whatever fruit came in this morning.', cta: 'See the menu', ctaUrl: '/menu', align: 'left' }),
          b('split', { title: 'Baked here, every night', body: p('Our starter is eleven years old and has a name. The flour comes from a mill forty minutes away, and the ovens go on at two.') }),
          b('prices', { title: 'Opening hours', items: [{ name: 'Tuesday to Friday', text: '', price: '7:00 to 15:00' }, { name: 'Saturday', text: '', price: '8:00 to 14:00' }, { name: 'Sunday and Monday', text: '', price: 'Closed' }] }),
          b('callout', { tone: 'tip', title: 'Find us', text: '12 Canal Row, opposite the footbridge. Bicycles can be left in the yard.' }),
        ]),
        newPage('/menu', 'Menu', [
          b('heading', { text: 'Menu', sub: 'Prices in Dash. Card and cash work too.' }),
          b('prices', { title: 'Bread', items: [{ name: 'Country sourdough', text: 'Wheat and rye, 800 g', price: '0.15' }, { name: 'Seeded tin loaf', text: 'Sunflower, flax and pumpkin', price: '0.14' }, { name: 'Baguette', text: 'Baked twice a day', price: '0.06' }] }),
          b('prices', { title: 'Sweet', items: [{ name: 'Cardamom bun', text: '', price: '0.08' }, { name: 'Seasonal fruit tart', text: 'Ask what is in it today', price: '0.11' }] }),
          b('prices', { title: 'Coffee', items: [{ name: 'Filter', text: 'Refills are free', price: '0.05' }, { name: 'Flat white', text: '', price: '0.07' }] }),
          b('pay', { label: 'Pay at the counter', note: 'Scan, type the amount, show us the screen.' }),
        ]),
      ]),
  },
  {
    id: 'creator',
    category: 'Publishing',
    name: 'Channel',
    about: 'For videos or a podcast: the latest episode up top, the rest as posts.',
    marks: ['2 pages', 'Video', 'Blog'],
    build: () =>
      site(
        'blossom',
        { title: 'Loaf Lab' },
        [
          newPage('/', '', [
            b('header', { name: 'Loaf Lab', tagline: 'Baking experiments that mostly work. New video every Sunday.', align: 'center' }),
            b('video', { caption: 'Paste the address of your latest video in the panel.' }),
            b('links', { style: 'buttons', items: [{ label: 'Watch on YouTube', url: 'https://youtube.com' }, { label: 'Watch on Odysee', url: 'https://odysee.com' }, { label: 'Listen as a podcast', url: 'https://example.com/feed' }] }),
            b('posts', { title: 'Episodes', show: 'latest', count: '3', style: 'cards' }),
            b('button', { label: 'Every episode', url: '/episodes', style: 'outline', align: 'center' }),
            b('pay', { label: 'Buy me a bag of flour', note: 'Tips keep the oven on.' }),
          ]),
          newPage('/episodes', 'Episodes', [b('heading', { text: 'Every episode' }), b('posts', { show: 'all', count: '9', style: 'cards' })]),
        ],
        [
          newPost('the-72-hour-dough', 'The 72 hour dough', [b('text', { body: p('Three days in the fridge, four ingredients, one very good pizza. Recipe and timings below the video.') }), b('video')], { date: '2026-11-29', summary: 'Is three days in the fridge worth it? Yes.', tags: 'pizza' }),
          newPost('can-you-bake-in-a-rice-cooker', 'Can you bake in a rice cooker?', [b('text', { body: p('You can. Whether you should is a different episode.') }), b('video')], { date: '2026-11-22', summary: 'A question nobody asked, answered anyway.', tags: 'experiments' }),
          newPost('sourdough-for-people-in-a-hurry', 'Sourdough for people in a hurry', [b('text', { body: p('A same-day loaf that still tastes of something.') }), b('video')], { date: '2026-11-15', summary: 'A same-day loaf that still tastes of something.', tags: 'bread' }),
        ],
      ),
  },
  {
    id: 'resume',
    category: 'Personal',
    name: 'Resume',
    about: 'A CV that reads well on a phone and prints on one sheet.',
    marks: ['1 page', 'Timeline'],
    build: () =>
      site('auto', { font: 'mix' }, [
        newPage('/', '', [
          b('header', { name: 'Daniel Osei', tagline: 'Backend engineer. I make slow systems fast and loud systems quiet.' }),
          b('links', { style: 'inline', items: [{ label: 'daniel@example.com', url: 'mailto:daniel@example.com' }, { label: 'GitHub', url: 'https://github.com' }, { label: 'Accra, or remote', url: '' }] }),
          b('heading', { text: 'Experience' }),
          b('timeline', {
            items: [
              { when: '2023 to now', title: 'Staff engineer, Meridian Pay', text: 'Cut settlement time from hours to seconds. Led a team of six.' },
              { when: '2019 to 2023', title: 'Senior engineer, Tally', text: 'Rebuilt the ledger on an event log. Zero lost entries since.' },
              { when: '2016 to 2019', title: 'Engineer, Kasa Mobile', text: 'Payments for two million feature phones.' },
            ],
          }),
          b('heading', { text: 'What I am good at' }),
          b('cards', { items: [{ image: '', title: 'Distributed systems', text: 'Consensus, queues, and the failures between them.', url: '' }, { image: '', title: 'Rust and Go', text: 'Eight years of each, in production.', url: '' }, { image: '', title: 'Teaching', text: 'I run a weekly study group on database internals.', url: '' }] }),
          b('heading', { text: 'Education' }),
          b('timeline', { items: [{ when: '2012 to 2016', title: 'BSc Computer Science', text: 'University of Ghana' }] }),
          b('footer', { text: 'References on request.' }),
        ]),
      ]),
  },
  {
    id: 'soon',
    category: 'Business',
    name: 'Coming soon',
    about: 'One screen that says something is on its way, and where to hear about it.',
    marks: ['1 page'],
    build: () =>
      site('terminal', {}, [
        newPage('/', '', [
          b('hero', { eyebrow: 'Status: building', title: 'Something is compiling', text: 'A new project lands here soon. Leave a line and I will tell you when.' , cta: 'Tell me when', ctaUrl: 'mailto:hello@example.com' }),
          b('links', { style: 'inline', items: [{ label: 'Follow the work', url: 'https://github.com' }, { label: 'Say hello', url: 'mailto:hello@example.com' }] }),
        ]),
      ]),
  },
];

/** The page a new site starts from when no template is chosen. */
export function starterPage(theme: Theme = 'auto'): PageModel {
  return site(theme, {}, [
    newPage('/', '', [
      b('header', { name: 'Your name', tagline: 'One line about you or your project.' }),
      b('text', { body: p('Say what this page is about. Select text to make it bold, add a link or a heading.') }),
      b('links', { items: [{ label: 'Write to me', url: 'mailto:you@example.com' }] }),
      b('footer', { text: 'Published on Dash Platform.' }),
    ]),
  ]);
}
