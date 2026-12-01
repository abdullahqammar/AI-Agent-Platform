function renderPage(workshop: boolean) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Service temporarily unavailable | AgentFlow</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100svh; display: grid; place-items: center; padding: 1.5rem;
    background: #11152d; color: #f6f5ff; font: 1rem/1.6 system-ui, sans-serif; }
  main { display: grid; grid-template-columns: 1.08fr 1fr; align-items: center; gap: clamp(2rem, 5vw, 5rem);
    width: min(58rem, 100%); padding: clamp(1.75rem, 5vw, 4rem); border: 1px solid #41486c;
    border-radius: 1.5rem; background: #1c2141; }
  .brand { font-weight: 750; font-size: 1.25rem; margin: 0 0 2rem; }
  .brand span { display: inline-grid; place-items: center; width: 1.9rem; height: 1.9rem; margin-right: .5rem;
    background: #6456d9; border-radius: .5rem; }
  h1 { margin: .25rem 0 .75rem; font-size: clamp(2rem, 5vw, 3.6rem); line-height: 1.04; letter-spacing: -.055em; }
  .status { color: #cabfff; margin: 0; font-weight: 700; }
  .description { color: #d6d9ee; max-width: 32ch; margin: 0 0 1.5rem; }
  a { display: inline-block; border-radius: .65rem; background: #d9d1ff; color: #1c144a;
    padding: .65rem 1.1rem; font-weight: 700; text-decoration: none; }
  a:hover { background: #f0eaff; }
  a:focus-visible { outline: 3px solid white; outline-offset: 4px; }
  .visual { position: relative; display: grid; place-items: center; overflow: hidden; aspect-ratio: 1;
    border: 1px solid #4d5280; border-radius: 1.2rem; background:
    radial-gradient(ellipse at 60% 40%, #453787 0%, #27264e 44%, #171d38 79%); }
  .orbit { position: absolute; width: 73%; height: 55%; border: 1px solid #9a83eb;
    border-radius: 50%; transform: rotate(-28deg); }
  .orbit:nth-child(2) { transform: rotate(31deg); opacity: .7; }
  .orbit:nth-child(3) { transform: rotate(85deg); opacity: .5; }
  .core { width: 32%; aspect-ratio: 1; border-radius: 50%; background: radial-gradient(circle at 32% 26%, #dfd4ff, #8b6ceb 53%, #543cad);
    box-shadow: 0 0 2.5rem #ad8afb70; }
  .signal { position: absolute; width: .65rem; height: .65rem; border-radius: 50%; background: #e7daff; box-shadow: 0 0 1rem #c6a8ff; }
  .signal.one { left: 20%; top: 60%; } .signal.two { right: 19%; top: 39%; } .signal.three { right: 37%; bottom: 15%; }
  .workshop { aspect-ratio: 1.4; background: #242040 url('/agentflow-repair-workshop.webp') center / cover no-repeat; }
  .alternate { display: inline-block; margin: .5rem 0 0 .65rem; padding: .4rem .2rem; background: transparent; color: #e0d9ff; }
  .alternate:hover { background: transparent; text-decoration: underline; }
  @media (max-width: 650px) {
    main { grid-template-columns: 1fr; gap: 1.5rem; }
    .visual { aspect-ratio: 1.6; } .brand { margin-bottom: 1.25rem; }
  }
</style>
</head>
<body>
<main>
  <div>
    <p class="brand"><span aria-hidden="true">A</span>AgentFlow</p>
    <p class="status">Service unavailable · 503</p>
    <h1>AgentFlow is temporarily unavailable</h1>
    <p class="description">We couldn’t open your workspace right now. Please try again in a moment.</p>
    <a href="/">Try again</a>
    <a class="alternate" href="${workshop ? "/unavailable" : "/unavailable?view=workshop"}">
      ${workshop ? "Orbital illustration" : "Workshop illustration"}
    </a>
  </div>
  ${workshop ? '<div class="visual workshop" aria-hidden="true"></div>' : `<div class="visual" aria-hidden="true">
    <div class="orbit"></div><div class="orbit"></div><div class="orbit"></div><div class="core"></div>
    <div class="signal one"></div><div class="signal two"></div><div class="signal three"></div>
  </div>`}
</main>
</body>
</html>`;
}

export function GET(request: Request) {
  const workshop = new URL(request.url).searchParams.get("view") === "workshop";
  return new Response(renderPage(workshop), {
    status: 503,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Retry-After": "60",
      "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
