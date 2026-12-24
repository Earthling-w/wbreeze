/**
 * 写清风 · WBreeze — S3 本地字表预览与专业词库
 * 全表规模遵循《通用规范汉字表》，网格展示为本地内置预览字集。
 */

export const CHAR_LEVELS = [
  { id: 'level-1', label: '一级字表', total: 3500, hint: '常用字' },
  { id: 'level-2', label: '二级字表', total: 3000, hint: '次常用字' },
  { id: 'level-3', label: '三级字表', total: 1605, hint: '生僻字' }
];

export const CHAR_SCRIPTS = [
  { id: 'simplified', label: '简' },
  { id: 'traditional', label: '繁' },
  { id: 'english', label: '英' }
];

export const DOMAINS = [
  { id: 'general', label: '通用', factor: 1, words: '日常 · 书信 · 随笔' },
  { id: 'civil', label: '土木交通', factor: 1.12, words: '桥梁 · 隧道 · 路基 · 涵洞' },
  { id: 'medical', label: '医学', factor: 1.18, words: '临床 · 病理 · 处方 · 影像' },
  { id: 'law', label: '法学', factor: 1.15, words: '诉讼 · 合同 · 判决 · 送达' },
  { id: 'finance', label: '金融', factor: 1.14, words: '利率 · 债券 · 估值 · 清算' }
];

const LEVEL_1 =
  '的一是了我不人在他有这个上们来到时大地为子中你说生国年着就那和要她出也得里后自以会家可下而过天去能对小多然于心学么之都好看起发当没成只如事把还用第样道想作种开美总从无情己面最女但现前些所同日手又行意动方期它头经长儿回位分爱老因很给名法间斯知世什两次使身者被高已亲其进此话常与活正感见明问力理尔点文几定本公特做外孩相西果走将月十实向声车全信重三机工物气每并别真打太新比才便夫再书部水像眼等体却加电主界门利海受听表德少克代员许先口由死安写性马光白或住难望教命花结乐色更拉东神记处让母父应直字场平报友关放至张认接告入笑内英军候民岁往何度山觉路带万男边风解叫任金快原吃妈变通师立象数四失满战远格士音轻目条呢病始达深完今提求清王化空业思切怎非找片罗钱吗语元喜曾离飞科言干流欢约各即指合反题必该论交终林请医晚制球决传画保读运及则房早院量苦火布品近坐产答星精视五连司巴奇管类未朋且婚台夜青北队久乎越观落尽形影红爸百令周吧识步希亚术留市半热送兴造谈容极随演收首根讲整式取照办强石古华拿计您装似足双妻尼转诉米称丽客南领节衣站黑刻统断福城故历惊脸选包紧争另建维绝树系伤示愿持千史谁准联妇纪基买志静阿诗独复痛消社算义竟确酒需单治卡幸兰念举仅钟怕共毛句息功官待究跟穿室易游程号居考突皮哪费倒价图具刚脑永歌响商礼细专黄块脚味灵改据般破引食仍存众注笔甚某沉血备习校默务土微娘须试怀料调广苏显赛查密议底列富梦错座参八除跑亮假印设线温虽掉京初养香停际致阳纸李纳验助冷遇航均迎';

const LEVEL_2 =
  '忐忑铿锵嶙峋徜徉旖旎缱绻氤氲蹉跎涟漪桎梏糟粕砥砺蹒跚喟恪偌踌躇潸缄妖娆逶迤纰漏翩跹狰狞璀璨斑斓惆怅徘徊狼狈尴尬慷慨憔悴憧憬朦胧蕴藉缥缈磅礴旮旯囫囵沦陷潇洒蹂躏赝觊觎忸怩狡黠颓唐汲取斟酌瑰宝翱翔澎湃蜿蜒崎岖抖擞寂寥蓑笠箴言虔诚皈依袈裟禅杖梵音邂逅罹难缱绻旖旎氤氲纨绔膏粱缱绻斑斓';

const LEVEL_3 =
  '龘靐齉齾爩麤龗鱻灪爨癵驫麣纞虋讟钃鸜麷鞻韽顳颥饢騺驪鱺鸝麡黵鼺齆齇舙舚躨龖厵飝刕剺劙厽叒壵孨孴巛巜弜彧忈惢掱瓩疒皛眰礨禸秝窾竻籲罒羴翽耷肜胾脔臸';

const TRADITIONAL =
  '春風又綠江南岸明月何時照我還落筆見自己一心一意寫字讀書清風雲山水長天地人和寧靜致遠紙上得來終覺淺絕知此事要躬行國學為中華文化之根筆墨紙硯詩書禮樂溫良恭儉讓仁義禮智信山水畫卷煙雨樓臺';

const ENGLISH =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789WBreeze Write Wind Ink Paper Calm Clear Life';

const PREVIEWS = {
  simplified: { 'level-1': LEVEL_1, 'level-2': LEVEL_2, 'level-3': LEVEL_3 },
  traditional: {
    'level-1': TRADITIONAL,
    'level-2': '縹緲朦朧躊躇蹣跚憔悴憧憬璀璨斑斕慷慨蒼穹翱翔澎湃蜿蜒',
    'level-3': '龘靐齉爩麤龗鱻灪爨驫麣纞虋讟钃鸜麷鞻'
  },
  english: { 'level-1': ENGLISH, 'level-2': ENGLISH, 'level-3': ENGLISH }
};

export function getPreviewChars(script, level) {
  const source = PREVIEWS[script]?.[level] || PREVIEWS.simplified[level] || '';
  return Array.from(new Set(source.split(''))).filter((char) => char.trim());
}

export function getDomain(domainId) {
  return DOMAINS.find((domain) => domain.id === domainId) || DOMAINS[0];
}
