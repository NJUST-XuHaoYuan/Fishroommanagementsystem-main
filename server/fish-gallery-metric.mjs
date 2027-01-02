// Fit once per immutable, environment-specific cover index. No query, label,
// account or supplemental photo participates in the fit. Keeping the same fit
// while adding references also prevents repeated uploads changing all scores.
const cache = new WeakMap();
const dimension = 384;
function center(v, mean) {
  const x = new Float64Array(dimension);
  let ss = 0;
  for (let i=0; i<dimension; i++) {
    x[i]=v[i]-mean[i];
    ss+=x[i]*x[i];
  }
  const length = Math.sqrt(ss);
  if (length > 1e-8) for (let i=0; i<dimension; i++) x[i]/=length;
  return x;
}

// A regularized covariance reduces the influence of directions that many
// unrelated images share. Solve L y = x instead of forming an inverse.
function fit(index) {
  const mean = new Float64Array(dimension);
  for (const v of index.values()) {
    for (let i=0; i<dimension; i++) mean[i]+=v[i]/index.size;
  }
  const lower = Array.from({length:dimension},(_,i)=>new Float64Array(i+1));
  for (const v of index.values()) {
    const x = center(v,mean);
    for (let i=0; i<dimension; i++) {
      const row = lower[i];
      const xi=x[i];
      for (let j=0; j<=i; j++) row[j]+=xi*x[j];
    }
  }
  const ridge = 0.6 * lower.reduce((s,r,i)=>s+r[i],0)/dimension;
  if (!(ridge>1e-8)) return null;
  for (let i=0; i<dimension; i++) {
    const row=lower[i];
    for (let j=0; j<=i; j++) {
      const other=lower[j];
      let sum=row[j];
      for (let k=0;k<j;k++) sum-=row[k]*other[k];
      row[j]=i===j ? Math.sqrt(sum+ridge) : sum/other[j];
    }
  }
  function transform(vector) {
    const x = center(vector,mean);
    let ss=0;
    for (let i=0; i<dimension; i++) {
      const row=lower[i];
      let sum=x[i];
      for (let j=0; j<i; j++) sum-=row[j]*x[j];
      x[i]=sum/row[i];
      ss+=x[i]*x[i];
    }
    const length = Math.sqrt(ss);
    if (length < 1e-8) return vector;
    for (let i=0; i<dimension; i++) x[i]/=length;
    return x;
  }
  const covers = new WeakMap();
  for (const v of index.values()) covers.set(v,transform(v));
  return vector => covers.get(vector) || transform(vector);
}

export function galleryMetric(index) {
  if (!index || index.size<dimension) return null;
  if (!cache.has(index)) cache.set(index,fit(index));
  return cache.get(index);
}
