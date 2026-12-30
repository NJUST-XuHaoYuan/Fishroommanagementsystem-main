import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
let vite, helper;
before(async () => { vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true, entries: [] } }); helper = await vite.ssrLoadModule('/src/app/utils/maintenancePlanTargets.ts'); });
after(async () => { await vite?.close(); });
test('maintenance operations preserve group versus fish scope and exclude loss', () => {
  for (const type of ['feeding', 'water_change', 'measurement']) { assert.equal(helper.maintenanceTypeAllowed('group', type), true); assert.equal(helper.maintenanceTypeAllowed('fish', type), false); }
  for (const type of ['inspection', 'treatment', 'other']) assert.equal(helper.maintenanceTypeAllowed('fish', type), true);
  assert.equal(helper.maintenanceTypeAllowed('group', 'media'), false);
  assert.equal(helper.maintenanceTypeAllowed('fish', 'media'), true);
  assert.equal(helper.maintenanceTypeAllowed('group', 'loss'), false);
  assert.equal(helper.maintenanceTypeAllowed('fish', 'loss'), false);
  assert.equal(helper.maintenanceRecordAction('treatment', 'group'), '下药');
  assert.equal(helper.maintenanceRecordAction('treatment', 'fish'), '治疗');
});
test('batch filter maps current live physical fish to groups without including lost or transferred fish', () => {
  const groups = [{id:'g1',siteId:'nanjing',name:'一',subTanks:[{id:'a'}]}, {id:'g2',siteId:'nanjing',name:'二',subTanks:[{id:'b'}]}, {id:'g3',siteId:'jiangyin',name:'三',subTanks:[{id:'c'}]}, {id:'g4',siteId:'nanjing',name:'空缸',subTanks:[]}];
  const stock = [
    {id:'live',batchId:'batch',siteId:'nanjing',subTankId:'a',status:'healthy'},
    {id:'sold-not-shipped',batchId:'batch',siteId:'nanjing',subTankId:'a',status:'healthy',sold:true},
    {id:'lost',batchId:'batch',siteId:'nanjing',subTankId:'b',status:'healthy',lost:true},
    {id:'transit',batchId:'batch',siteId:'nanjing',subTankId:'b',status:'healthy',tankTransfer:{status:'in_transit'}},
    {id:'otherbatch',batchId:'other',siteId:'nanjing',subTankId:'b',status:'healthy'},
    {id:'other-site',batchId:'batch',siteId:'jiangyin',subTankId:'c',status:'healthy'},
  ];
  const state = {tankGroups:groups,stock,orders:[],shipments:[],inventoryProjection:{outStockIds:['shipped']}};
  const filtered = helper.maintenancePlanTargets(state,'nanjing','batch');
  assert.deepEqual(filtered.groups.map(group=>group.id), ['g1']);
  assert.deepEqual(filtered.fish.map(fish=>fish.id), ['live','sold-not-shipped']);
  assert.deepEqual(helper.maintenancePlanTargets(state,'nanjing').groups.map(group=>group.id),['g1','g2','g4']);
});
test('targets are distinct per fish and group, while action labels stay actual records', () => {
  assert.equal(helper.maintenanceTargetKey({targetType:'group',tankId:'g'}),'group:g');
  assert.equal(helper.maintenanceTargetKey({targetType:'fish',tankId:'g',stockItemId:'f'}),'fish:f');
  assert.equal(helper.maintenanceRecordAction('measurement','group'),'水质');
  assert.equal(helper.maintenanceRecordAction('media','fish'),'拍照／视频');
});
test('lost completion response reconciles only the same saved record, and cancelled tasks provide recovery', () => {
  const link={taskId:'task',completion:{kind:'dailyLog',recordId:'record'}};
  const task={id:'task',status:'completed',completion:{kind:'dailyLog',recordId:'record'}};
  assert.equal(helper.pendingMaintenanceCompletionState([task],link),'resolved');
  assert.equal(helper.pendingMaintenanceCompletionState([{...task,completion:{kind:'dailyLog',recordId:'other'}}],link),'unavailable');
  assert.equal(helper.pendingMaintenanceCompletionState([{...task,status:'cancelled'}],link),'unavailable');
  assert.equal(helper.pendingMaintenanceCompletionState([],link),'unavailable');
  assert.equal(helper.pendingMaintenanceCompletionState([{...task,status:'in_progress',completion:undefined}],link),'retry');
});

test('fish search covers current group, sub-tank, fish, product and treatment bucket; no labels sent to server', () => {
  const state = {
    stock: [
      { id:'f-1',siteId:'nanjing',subTankId:'n1',productId:'p',code:'XY-009',offTankTreatment:{bucketNo:'12'} },
      { id:'other-site',siteId:'jiangyin',subTankId:'n1',productId:'p' },
      { id:'sold',siteId:'nanjing',subTankId:'n1',sold:true,productId:'p' },
      { id:'gone',siteId:'nanjing',subTankId:'n1',lost:true,productId:'p' },
    ],
    products:[{id:'p',name:'火焰仙'}], tankGroups:[{id:'g',siteId:'nanjing',name:'西区',subTanks:[{id:'n1',name:'A-23'}]}],
  };
  const options = helper.maintenanceTargetOptions(state,'nanjing','','fish');
  assert.deepEqual(options.map(item=>item.key),['fish:f-1','fish:sold']);
  assert.deepEqual(options[0].target,{targetType:'fish',stockItemId:'f-1',tankId:'g'});
  for (const text of ['a-23','西区','治疗桶 12','火焰仙','xy-009']) assert.ok(options[0].search.includes(text));
  state.tankGroups.push({id:'duplicate',siteId:'nanjing',name:'东区',subTanks:[{id:'n1'}]});
  assert.deepEqual(helper.maintenanceTargetOptions(state,'nanjing','','fish'),[]);
});
