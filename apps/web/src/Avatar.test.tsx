// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { afterEach, expect, test } from 'vitest';
import { Avatar } from './components';
const styles = readFileSync('src/styles.css', 'utf8');

afterEach(() => { document.head.replaceChildren(); document.body.replaceChildren(); });

test.each(['human', 'agent'] as const)('the same %s keeps its avatar colors across message positions and workspace surfaces', kind => {
  const style = document.createElement('style'); style.textContent = styles; document.head.append(style);
  const actor = { name: 'Alex Morgan', kind };
  document.body.innerHTML = renderToStaticMarkup(<>
    <Avatar actor={actor} />
    <section>{[0, 1, 2].map(index => <article className="message" key={index}><Avatar actor={actor} /></article>)}</section>
    <section>{[0, 1].map(index => <div className="member-row" key={index}><Avatar actor={actor} small /></div>)}</section>
    <div className="avatar-stack"><Avatar actor={actor} small /><Avatar actor={actor} small /></div>
  </>);
  const avatars = [...document.querySelectorAll<HTMLElement>('.avatar')];
  const colors = avatars.map(avatar => {
    const computed = getComputedStyle(avatar);
    return { color: computed.color, background: computed.backgroundColor };
  });
  expect(colors[0]?.color).not.toBe(''); expect(colors[0]?.background).not.toBe('');
  for (const color of colors) expect(color).toEqual(colors[0]);
  expect(avatars.every(avatar => avatar.title === `Alex Morgan${kind === 'agent' ? ' · Agent' : ''}`)).toBe(true);
});
