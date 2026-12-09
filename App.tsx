/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export default function App() {
  const params = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '');
  params.set('v', '20261207k');
  const portalSrc = `./portal/index.html?${params.toString()}`;

  return (
    <main className="w-full min-h-dvh overflow-x-hidden overflow-y-auto bg-white flex flex-col">
      <iframe
        title="සලිදු මදුක්‍රිශාන් | මාර්ගගත විභාග ද්වාරය"
        src={portalSrc}
        className="w-full flex-1 min-h-dvh border-0 block"
      />
    </main>
  );
}
