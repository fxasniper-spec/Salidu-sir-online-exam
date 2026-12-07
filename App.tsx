/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export default function App() {
  const params = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '');
  params.set('v', '20261207g');
  const portalSrc = `./portal/index.html?${params.toString()}`;

  return (
    <main className="w-screen h-screen overflow-hidden bg-white">
      <iframe
        title="සලිදු මදුක්‍රිශාන් | මාර්ගගත විභාග ද්වාරය"
        src={portalSrc}
        className="w-full h-full border-0 block"
      />
    </main>
  );
}
