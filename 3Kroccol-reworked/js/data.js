/**
 * Static game data tables for 曹魏開國 - 遊戲追蹤器.
 * Zero DOM dependencies, zero runtime state. Safe to import in Node tests.
 */

const CONFIG={kangcaoThreshold:6,autoTurnThreshold:7,maxAntiCao:4};
const MAX_STAT=7;

const stateSequence=[
  {num:"3",color:"cao"},{num:"3",color:"anti-cao"},
  {num:"2",color:"cao"},{num:"2",color:"anti-cao"},
  {num:"1",color:"cao"},{num:"1",color:"anti-cao"}
];

const DIPLO_LEVEL={'content-fancao':0,'content-zhongli':1,'content-liancao':2};

const FC={
  caocao:{o:'#3385ff',i:'#99ddff',b:'#3385ff'},
  liubei:{o:'#008000',i:'#96b69e',b:'#008000'},
  liubiao:{o:'#4d0099',i:'#b1aed0',b:'#4d0099'},
  zhangxiu:{o:'#ff471a',i:'#e4a89b',b:'#ff471a'},
  yuanshu:{o:'#ffb84d',i:'#ffeb99',b:'#ffb84d'},
  zhangyang:{o:'#cea67e',i:'#e3ccb5',b:'#cea67e'},
  lvbu:{o:'#4d4d4d',i:'#e6e6e6',b:'#4d4d4d'}
};

const PROVINCE_RESOURCES={
  'region-henei':1,'region-yingchuan':2,'region-chenliu':2,'region-nanyang':1,
  'region-runan':1,'region-xiangyang':2,'region-anfeng':1,'region-jiyin':1,
  'region-langya':1,'region-xiapi':2,'region-huainan':2,'region-qiao':1,'region-pei':1
};

const PROVINCE_POLYGONS = {
  'region-henei':     [[0,0],[500,0],[400,200],[0,200]],
  'region-yingchuan': [[0,200],[400,200],[400,450],[0,450]],
  'region-chenliu':   [[400,200],[500,0],[650,0],[650,450],[400,450]],
  'region-huainan':   [[850,600],[1200,600],[1200,700],[1450,700],[1450,950],[850,950]],
  'region-qiao':      [[650,200],[950,200],[950,600],[850,600],[650,450]],
  'region-pei':       [[950,200],[1200,200],[1200,600],[950,600]],
  'region-nanyang':   [[0,450],[300,450],[300,700],[0,700]],
  'region-runan':     [[300,450],[650,450],[850,600],[850,700],[300,700]],
  'region-xiangyang': [[0,700],[400,700],[400,950],[0,950]],
  'region-anfeng':    [[400,700],[850,700],[850,950],[400,950]],
  'region-jiyin':     [[650,0],[1100,0],[1100,200],[650,200]],
  'region-langya':    [[1100,0],[1450,0],[1450,300],[1200,300],[1200,200],[1100,200]],
  'region-xiapi':     [[1200,300],[1450,300],[1450,700],[1200,700]]
};

const PROVINCE_ADJ = {
  'region-henei':     ['region-yingchuan','region-chenliu'],
  'region-yingchuan': ['region-henei','region-chenliu','region-nanyang','region-runan'],
  'region-chenliu':   ['region-henei','region-yingchuan','region-jiyin','region-qiao','region-runan'],
  'region-jiyin':     ['region-chenliu','region-langya','region-qiao','region-pei'],
  'region-langya':    ['region-jiyin','region-pei','region-xiapi'],
  'region-qiao':      ['region-chenliu','region-jiyin','region-pei','region-runan','region-huainan'],
  'region-pei':       ['region-jiyin','region-langya','region-qiao','region-xiapi','region-huainan'],
  'region-xiapi':     ['region-langya','region-pei','region-huainan'],
  'region-nanyang':   ['region-yingchuan','region-runan','region-xiangyang'],
  'region-runan':     ['region-yingchuan','region-chenliu','region-qiao','region-nanyang','region-xiangyang','region-anfeng','region-huainan'],
  'region-xiangyang': ['region-nanyang','region-runan','region-anfeng'],
  'region-anfeng':    ['region-runan','region-xiangyang','region-huainan'],
  'region-huainan':   ['region-qiao','region-pei','region-xiapi','region-runan','region-anfeng']
};

const troopConfig={
  caocao:{name:['曹','操'],maxHp:4,combat:4,startProvince:'region-qiao',faction:'caocao'},
  xiahoudun:{name:['夏','侯','惇'],maxHp:4,combat:2,startProvince:'region-qiao',faction:'caocao'},
  yujin:{name:['于','禁'],maxHp:2,combat:3,startProvince:'region-chenliu',faction:'caocao'},
  caoren:{name:['曹','仁'],maxHp:4,combat:3,startProvince:'region-runan',faction:'caocao'},
  caohong:{name:['曹','洪'],maxHp:3,combat:2,startProvince:'region-jiyin',faction:'caocao'},
  dianwei:{name:['典','韋'],maxHp:1,combat:5,startProvince:'region-jiyin',faction:'caocao'},
  xiahouyuan:{name:['夏','侯','淵'],maxHp:2,combat:3,startProvince:'region-yingchuan',cavalry:true,faction:'caocao'},
  lejin:{name:['樂','進'],maxHp:2,combat:3,startProvince:'region-yingchuan',faction:'caocao'},
  xuhuang:{name:['徐','晃'],maxHp:3,combat:3,startProvince:'available',cavalry:true,faction:'caocao'},
  liubei_troop:{name:['劉','備'],maxHp:3,combat:2,startProvince:'region-pei',faction:'liubei'},
  guanyu:{name:['關','羽'],maxHp:2,combat:4,startProvince:'region-pei',faction:'liubei'},
  zhangfei:{name:['張','飛'],maxHp:1,combat:5,startProvince:'region-pei',faction:'liubei'},
  huangzhong:{name:['黃','忠'],maxHp:2,combat:4,startProvince:'available',faction:'liubiao'},
  caimao:{name:['蔡','瑁'],maxHp:4,combat:2,startProvince:'region-xiangyang',faction:'liubiao'},
  huangzhu:{name:['黃','祖'],maxHp:4,combat:2,startProvince:'region-anfeng',faction:'liubiao'},
  ganning:{name:['甘','寧'],maxHp:3,combat:3,startProvince:'region-anfeng',faction:'liubiao'},
  zhangxiu_troop:{name:['張','繡'],maxHp:4,combat:3,startProvince:'region-nanyang',faction:'zhangxiu'},
  hucheer:{name:['胡','車','兒'],maxHp:1,combat:4,startProvince:'region-nanyang',faction:'zhangxiu'},
  yangfeng:{name:['楊','奉'],maxHp:2,combat:3,startProvince:'available',cavalry:true,faction:'yuanshu'},
  jiling:{name:['紀','靈'],maxHp:4,combat:2,startProvince:'region-huainan',faction:'yuanshu'},
  yuanshu_troop:{name:['袁','術'],maxHp:4,combat:2,startProvince:'region-huainan',faction:'yuanshu'},
  zhangyang_troop:{name:['張','揚'],maxHp:4,combat:2,startProvince:'region-henei',cavalry:true,faction:'zhangyang'},
  lvbu_troop:{name:['呂','布'],maxHp:2,combat:4,startProvince:'region-xiapi',cavalry:true,faction:'lvbu'},
  zhangliao:{name:['張','遼'],maxHp:1,combat:5,startProvince:'available',cavalry:true,faction:'lvbu'},
  gaoshun:{name:['高','順'],maxHp:1,combat:5,startProvince:'region-xiapi',faction:'lvbu'},
  zangba:{name:['臧','霸'],maxHp:2,combat:2,startProvince:'region-langya',faction:'lvbu'},
  xuchu:{name:['許','褚'],maxHp:1,combat:5,cost:2,startProvince:'external',faction:'caocao'},
  mifang:{name:['糜','芳'],maxHp:2,combat:2,cost:1,startProvince:'external',faction:'liubei'},
  liupan:{name:['劉','磐'],maxHp:1,combat:4,cost:1,startProvince:'external',faction:'liubiao'},
  wenping:{name:['文','聘'],maxHp:2,combat:3,cost:1,startProvince:'external',faction:'liubiao'},
  suigu:{name:['眭','固'],maxHp:2,combat:2,cost:1,startProvince:'external',cavalry:true,faction:'zhangyang'}
};

const troopDefaults={};
for(const id in troopConfig){
  const c=troopConfig[id];
  troopDefaults[id]={maxHp:c.maxHp, combat:c.combat, cavalry:!!c.cavalry};
}

const FORBIDDEN_RECTS={
  'region-henei':[{x:380,y:0,w:120,h:200}],
  'region-chenliu':[{x:0,y:0,w:100,h:200}],
  'region-qiao':[{x:0,y:250,w:200,h:150}],
  'region-pei':[{x:150,y:0,w:100,h:100}],
  'region-huainan':[{x:350,y:0,w:250,h:100}],
  'region-yingchuan':[{x:0,y:125,w:125,h:125}]
};

export const FACTION_DICE_MAP = Object.freeze({
  liubei: 1,
  liubiao: 2,
  zhangxiu: 3,
  zhangyang: 4,
  yuanshu: 5,
  lvbu: 6
});

export const ALL_PROVINCE_IDS = Object.keys(PROVINCE_POLYGONS);
export const VALID_PROVINCE_ID_SET = new Set(ALL_PROVINCE_IDS);

export const PROVINCE_BOUNDS = Object.freeze({
  'region-henei':     { width: 500, height: 200, top: 0,   left: 0    },
  'region-yingchuan': { width: 384, height: 250, top: 200, left: 16   },
  'region-chenliu':   { width: 250, height: 450, top: 0,   left: 400  },
  'region-nanyang':   { width: 292, height: 250, top: 450, left: 8    },
  'region-runan':     { width: 550, height: 250, top: 450, left: 300  },
  'region-xiangyang': { width: 376, height: 250, top: 700, left: 24   },
  'region-anfeng':    { width: 450, height: 250, top: 700, left: 400  },
  'region-jiyin':     { width: 450, height: 200, top: 0,   left: 650  },
  'region-langya':    { width: 350, height: 300, top: 0,   left: 1100 },
  'region-xiapi':     { width: 250, height: 400, top: 300, left: 1200 },
  'region-huainan':   { width: 600, height: 350, top: 600, left: 850  },
  'region-qiao':      { width: 300, height: 400, top: 200, left: 650  },
  'region-pei':       { width: 250, height: 400, top: 200, left: 950  }
});

export {
  CONFIG,
  MAX_STAT,
  stateSequence,
  DIPLO_LEVEL,
  FC,
  PROVINCE_RESOURCES,
  PROVINCE_POLYGONS,
  PROVINCE_ADJ,
  troopConfig,
  troopDefaults,
  FORBIDDEN_RECTS
};
