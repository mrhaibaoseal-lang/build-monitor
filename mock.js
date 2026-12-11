// 僅供驗收：網址加 ?mock=running|stuck|failed|idle 使用假資料，不會連 GitHub。
window.MOCK = true;
(() => {
  const mode = new URLSearchParams(location.search).get('mock');
  const now = Date.now(), iso = o => new Date(now + o * 1000).toISOString();
  const names = ['依賴安裝', '編譯', '打包 IPA', '上傳'];
  const med = [30, 240, 60, 20];
  const mkSteps = (doneN, elapsed, failAt) => names.map((n, i) => i < doneN ? { name: n, status: 'completed', conclusion: i === failAt ? 'failure' : 'success', started_at: iso(-1000), completed_at: iso(-900) }
    : i === doneN && failAt == null ? { name: n, status: 'in_progress', started_at: iso(-elapsed) } : { name: n, status: 'queued' });
  const repo = (full, status, conclusion, steps) => ({ full, status, conclusion, steps });
  const defs = {
    running: [['demo/app-a', 'in_progress', null, mkSteps(1, 100)], ['demo/app-b', 'completed', 'success', mkSteps(4, 0)]],
    stuck: [['demo/app-a', 'in_progress', null, mkSteps(1, 700)]],
    failed: [['demo/app-a', 'completed', 'failure', names.map((n, i) => ({ name: n, status: 'completed', conclusion: i < 1 ? 'success' : i === 1 ? 'failure' : undefined, started_at: iso(-500), completed_at: iso(-400) })).slice(0, 2)]],
    idle: [['demo/app-a', 'completed', 'success', mkSteps(4, 0)]]
  }[mode] || [];
  const runOf = (n, st, c) => ({ id: 1, workflow_id: 9, status: st, conclusion: c, html_url: 'https://github.com/' + n + '/actions/runs/1', created_at: iso(-300), run_started_at: iso(-300), updated_at: iso(-60) });
  const histJobs = { jobs: [{ name: 'build', steps: names.map((n, i) => ({ name: n, status: 'completed', conclusion: 'success', started_at: iso(-1000), completed_at: iso(-1000 + med[i]) })) }] };
  window.fetch = async url => {
    const p = String(url).replace('https://api.github.com', '');
    const J = o => ({ ok: true, status: 200, json: async () => o });
    if (p.startsWith('/user/repos')) return J(defs.map(d => ({ full_name: d[0], archived: false })));
    let m;
    if ((m = p.match(/^\/repos\/(.+?\/.+?)\/actions\/runs\?/))) { const d = defs.find(x => x[0] === m[1]); return J({ workflow_runs: [runOf(d[0], d[1], d[2])] }); }
    if (p.includes('/workflows/')) return J({ workflow_runs: [{ id: 101 }, { id: 102 }, { id: 103 }] });
    if ((m = p.match(/^\/repos\/(.+?\/.+?)\/actions\/runs\/(\d+)\/jobs/))) {
      if (+m[2] > 1) return J(histJobs);
      const d = defs.find(x => x[0] === m[1]);
      const failed = d[2] === 'failure';
      return J({ jobs: [{ name: 'build', status: d[1], conclusion: d[2], html_url: 'https://github.com/' + m[1] + '/actions/runs/1/job/5', steps: d[3] }] });
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
})();
