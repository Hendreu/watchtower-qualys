import { Component, memo, useId, useMemo, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Icon } from './Icon.jsx';
import { hugeTable, linkKind, readOutput, requestText, SOURCES, sourceOf, toolName, toolState, tooNested } from './tools.js';
import './evidence.css';

const STATES = { running: 'Consultando', done: 'Respondeu', failed: 'Falhou', stopped: 'Interrompida' };
const ICONS = { done: 'check', failed: 'close', stopped: 'dash' };

export function Query({ part, busy }) {
  const id = useId();
  const detail = useRef(null);
  const [open, setOpen] = useState(false);
  const output = useMemo(() => readOutput(part.output), [part.output]);
  const name = toolName(part);
  const source = sourceOf(name);
  const state = toolState(part, busy);
  const count = state === 'done' && output.count ? `, ${output.count}` : '';
  const request = open && requestText(part);
  const result = open && (part.errorText ?? output.text);
  // A pressed target is left to the browser: closing here would make the click on the query button open it again.
  const closeOnLeave = ({ relatedTarget: to }) => {
    if (to && !detail.current.contains(to) && !to.matches(':active')) detail.current.hidePopover();
  };
  return (
    <div className={`tool ${state}`} onBlur={closeOnLeave}>
      <button type="button" popoverTarget={id}>
        {state === 'running' ? <span className="spin" /> : <Icon name={ICONS[state]} />}
        <span><b>{SOURCES[source]}</b> <span className="state">{STATES[state]}{count}</span></span>
        <Icon name="next" />
      </button>
      <section className="detail" tabIndex={-1} ref={detail} id={id} popover="auto" aria-label={`Consulta: ${SOURCES[source]}`} onToggle={(e) => setOpen(e.newState === 'open')}>
        <header>
          <div>
            <h3>{SOURCES[source]}</h3>
            <p>{name}</p>
            <p>{STATES[state]}{count}</p>
          </div>
          <button type="button" className="line" popoverTarget={id} popoverTargetAction="hide">Fechar</button>
        </header>
        {request && <><h4>Pedido</h4><pre tabIndex={0}>{request}</pre></>}
        {result && <><h4>{state === 'failed' ? 'Erro' : 'Resultado'}</h4><pre tabIndex={0}>{result}</pre></>}
      </section>
    </div>
  );
}

const textOf = (node) => node.value ?? node.children?.map(textOf).join('') ?? '';

// The address to write next to a link that is not clickable, unless its text already is the address.
function addressOf(node) {
  const href = node.properties?.href;
  if (!href || linkKind(href) !== 'text') return '';
  // Markdown itself adds these prefixes to a bare e-mail or www address.
  return [href, href.replace(/^(mailto:|http:\/\/)/, '')].includes(textOf(node)) ? '' : href;
}
const shownLength = (node) => (node.value ?? addressOf(node)).length + (node.children ?? []).reduce((sum, child) => sum + shownLength(child), 0);
const cell = (Tag) => ({ node, ...props }) => <Tag {...props} className={shownLength(node) <= 32 ? 'short' : undefined} />;

function Link({ node, ...props }) {
  const kind = props.href && linkKind(props.href);
  if (kind === 'page') return <a {...props} />;
  if (kind === 'site') return <a {...props} target="_blank" rel="noopener noreferrer" />;
  const address = addressOf(node);
  return <>{props.children}{address && <> <code>{address}</code></>}</>;
}

const components = {
  h1: 'h3',
  h2: 'h3',
  a: Link,
  pre: ({ node, ...props }) => <pre {...props} tabIndex={0} />,
  table: ({ node, ...props }) => <div className="table" tabIndex={0} role="region" aria-label="Tabela"><table {...props} /></div>,
  th: cell('th'),
  td: cell('td'),
};
const plugins = [remarkGfm];

const Raw = ({ text }) => <pre className="raw" tabIndex={0}>{text}</pre>;

// Without it, one answer that Markdown cannot render would blank the whole page.
class Safe extends Component {
  state = { failed: false };
  static getDerivedStateFromError = () => ({ failed: true });
  render() { return this.state.failed ? <Raw text={this.props.text} /> : this.props.children; }
}

// A remote image URL could leak query results, so images never load.
export const Answer = memo(({ text }) => (tooNested(text) || hugeTable(text) ? <Raw text={text} /> : (
  <Safe text={text}>
    <Markdown remarkPlugins={plugins} disallowedElements={['img']} components={components}>{text}</Markdown>
  </Safe>
)));
