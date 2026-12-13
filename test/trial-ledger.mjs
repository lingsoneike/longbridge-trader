export function addPair(paper,i,start) {
  const rows=paper.state.orders
  for(const side of ['Buy','Sell']) {
    const buy=side==='Buy', time=new Date(start+(buy?0:1000)).toISOString()
    const price=buy ? 100 : 99
    rows.push({ id:`P${String(++paper.state.seq).padStart(6,'0')}`, symbol:'700.HK', currency:'HKD', mode:'paper', book:'paper', status:'Filled',
      createdAt:time, filledAt:time, side, quantity:1, filledQuantity:1, avgFillPrice:price, fees:{total:1}, notional:price,
      claimedConfidence:0.95, evidenceSnapshot:[{tier:'filing', freshness:1, site:'PRIVATE', direction:'bullish', verified:true}],
      realizedPnl:buy ? 0 : -3, note:`PRIVATE ${i}` })
  }
  paper.state.cash.HKD-=3
}
export function trialLedger(n=30) {
  const createdAt='2025-01-01T00:00:00Z'
  const paper={ initialCash:{HKD:1000000},state:{ version:3,seq:0,createdAt,orders:[],cash:{HKD:1000000},adjustments:[],positions:{},shorts:{},realized:{} } }
  for(let i=1;i<=n;i++) addPair(paper,i,Date.parse(createdAt)+i*60000)
  return paper
}
