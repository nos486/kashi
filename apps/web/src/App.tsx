import { normalizeCode } from '@kashi/core';
import { usePath } from './router';
import { Home } from './pages/Home';
import { Control } from './pages/Control';
import { Screen } from './pages/Screen';

export function App() {
  const path = usePath();
  const m = path.match(/^\/w\/([^/]+)\/(control|screen)\/?$/);
  if (m) {
    const code = normalizeCode(decodeURIComponent(m[1]));
    return m[2] === 'control' ? <Control key={code} code={code} /> : <Screen key={code} code={code} />;
  }
  return <Home />;
}
