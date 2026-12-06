/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export default function App() {
  const params = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '');
  params.set('v', '20261204e');
  const portalSrc = `./portal/index.html?${params.toString()}`;

  return (
    <main className="w-screen h-screen overflow-hidden bg-white">
      <iframe
        title="Exam Portal"
        src={portalSrc}
        className="w-full h-full border-0 block"
      />
    </main>
  );
}
