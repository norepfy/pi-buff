// Independent synthetic provider records. Only query and rows go to search().
const topics = [
  [
    "zh-refund", "退款 期限", "个人订单在签收后多少天内可申请退款？",
    "个人订单的退款申请期限为签收后14天。",
    "企业订单的退款申请期限为签收后30天。",
    "帮助中心按地区列出服务站地址和营业时间。|通知会发送到登记邮箱，也可在消息中心查看。|如需修改联系方式，请在个人资料中更新。|电子凭证可以下载，纸质副本可到服务台领取。",
  ],
  [
    "zh-rail", "夜班 末班", "北线夜班末班车几点发车？",
    "北线夜班列车的末班发车时间为23:45。",
    "南线夜班列车的末班发车时间为22:15。",
    "乘客可在站厅查看换乘示意图。|大型行李请使用东侧升降机。|失物招领处设在正门旁，领取时需出示证明。|无障碍通道可通往各站台，沿途设有指示牌。",
  ],
  [
    "zh-joined", "海岛露营预约时间", "海岛露营何时开放预约？",
    "海岛露营的预约开放时间为每周三上午九点。",
    "海岛露营装备的预约时间为每周一上午八点。",
    "游客中心展出当地动植物的照片。|步道沿岸设有饮水设备，请自备水瓶。|天气变化可能影响渡轮运行，出行前请查看港口公告。|夜间请保持安静，并将垃圾带离现场。",
  ],
  [
    "zh-single", "押金", "普通自行车的押金是多少？",
    "普通自行车的押金是80元。",
    "电动自行车的押金是160元。",
    "公园内推荐沿蓝色路线骑行。|河岸附近禁止停车，桥上请减速慢行。|每个租赁点均提供头盔和简单维修工具。|儿童座椅需提前登记，可在入口处领取。",
  ],
  [
    "ja", "図書館の貸出日数", "市立図書館の一般書は何日借りられますか？",
    "市立図書館での一般書の貸出日数は21日です。",
    "大学図書館の貸出日数は10日です。",
    "入口には館内案内図があります。|閲覧室での飲食はご遠慮ください。|新聞と雑誌は窓際の棚にあります。|持ち物は受付横のロッカーにお預けください。",
  ],
  [
    "ko", "서울 요금", "서울 구간의 성인 요금은 얼마인가요?",
    "서울 구간의 성인 요금은 1700원입니다.",
    "서울 구간의 어린이 요금은 800원입니다.",
    "승차권은 매표소에서 구입할 수 있습니다.|분실물은 안내소에 문의하세요.|역 안에서는 금연입니다.|열차가 도착하면 안전선 뒤에서 기다려 주세요.",
  ],
  [
    "th", "เวลาเปิดตลาด", "ตลาดเช้าเปิดประตูกี่โมง",
    "ตลาดเช้ากำหนดเวลาเปิดประตูไว้ที่ 06:15 นาฬิกา",
    "เวลาเปิดตลาดกลางคืนคือ 18:30 นาฬิกา",
    "โปรดนำถุงผ้ามาเองและช่วยกันรักษาความสะอาด|จุดบริการข้อมูลอยู่ใกล้ทางเข้า|มีที่จอดรถด้านหลังอาคาร|ร้านค้ารับชำระด้วยเงินสด",
  ],
  [
    "ar", "موعد التسجيل", "ما موعد التسجيل للطلاب الجدد؟",
    "موعد التسجيل للطلاب الجدد هو ١٢ مايو.",
    "موعد التسجيل للخريجين هو ٢ يونيو.",
    "يقع مكتب المساعدة بجوار المدخل الرئيسي.|يمكن الحصول على خريطة مجانية من الاستقبال.|يرجى إحضار بطاقة الهوية عند الزيارة.|تتوفر قاعة هادئة للقراءة.",
  ],
  [
    "en-short", "UK EV", "How much is the UK EV grant for vans?",
    "The UK EV grant for vans is £2400.",
    "The UK EV grant for taxis is £1100.",
    "Applications are assessed by a regional office.|A receipt is sent by post on completion.|Applicants may also request a paper copy at the desk.|Contact addresses are listed in the directory.",
  ],
  [
    "en", "orchard harvest date", "When is the west orchard harvest?",
    "The west orchard harvest date is September 17.",
    "The east orchard harvest date is August 29.",
    "Volunteers should bring gloves and sturdy boots.|Tools are available from the shed by the pond.|The footpath is steep beyond the stone wall.|Please keep the gate closed to protect the trees.",
  ],
  [
    "fr", "durée du prêt", "Combien de temps peut-on emprunter le matériel ?",
    "La durée du prêt de matériel est de 48 heures.",
    "La durée du prêt de livres est de 15 jours.",
    "Les visiteurs peuvent consulter le plan à l’entrée.|Une pièce d’identité est nécessaire à l’accueil.|Veuillez respecter le silence dans les salles.|Un casier est disponible pour chaque personne.",
  ],
  [
    "es", "límite de equipaje", "¿Cuánto equipaje se admite en cabina?",
    "El límite de equipaje en cabina es de 8 kg.",
    "El límite de equipaje en bodega es de 23 kg.",
    "La oficina de atención está junto a la entrada.|El personal puede facilitar un mapa del aeropuerto.|Las puertas se indican en la pantalla central.|La zona de espera dispone de asientos.",
  ],
  [
    "id", "ax-7.2 timeout", "What is the client timeout for ax-7.2?",
    "The ax-7.2 client timeout is 950 ms.",
    "The ax-7.1 client timeout is 400 ms.",
    "Each release includes a migration guide.|The online index lists all supported platforms.|Configuration examples use local paths.|The archive stores one file for each previous build.",
  ],
];

// Use complete lines, not cuts through words or numeric tokens.
function pad(lines, size = 660) {
  let out = "";
  for (let i = 0; out.length < size; i++) out += lines[i % lines.length] + "\n";
  return out.trimEnd();
}

function record(topic, layout, query, question, gold, foil, snippets, target = 0) {
  const id = topic + "/" + layout;
  const rows = snippets.map((snippet, i) => ({
    url: "https://archive.invalid/" + (i + 1),
    title: "Bulletin " + (i + 1),
    snippet,
  }));
  return { id, question, query, rows, target, gold, foil };
}

export function* fixtures() {
  for (const [topic, query, question, gold, foil, background] of topics) {
    const lines = background.split("|");
    const a = pad(lines), b = pad([...lines].reverse());
    for (const [layout, answer, other, ...parts] of [
      ["middle", gold, null, a, gold, b],
      ["rival-first", gold, foil, foil, a, gold, b],
      ["answer-first", gold, foil, gold, a, foil, b],
      ["rival-only", null, foil, a, foil, b],
      ["short", gold, null, lines[0], gold],
      ["unrelated", null, null, ...lines.slice(0, 2)],
    ]) yield record(topic, layout, query, question, answer, other, [parts.join("\n")]);
  }

  const extra = (...args) => record("stress", ...args);
  const intro = pad(["入馆请在服务台登记。", "展厅内禁止使用闪光灯。", "公共休息区位于二楼。"]);
  const fee = "周末的门票价格为每人65元。";
  yield extra("unbroken", "门票 价格", "周末的门票多少钱？", fee, null, [intro.replaceAll("\n", "") + fee + intro.replaceAll("\n", "")]);

  const rate = "The resident parking fee is $16 per month.";
  const visitor = "The visitor parking fee is $9 per day.";
  const menu = pad(["Parking fee history", "Parking fee map", "Parking fee help", "Parking fee by zone"]);
  yield extra("heading", "resident parking fee", "What is the monthly resident parking fee?", rate, visitor, [
    ["## Parking fee", visitor, menu, "## Resident", rate, menu].join("\n"),
  ]);

  const date = "本馆将于六月八日恢复接待公众。";
  yield extra("paraphrase", "重新 开放 日期", "哪天重新开放？", date, null, [[intro, date, intro].join("\n")]);

  const price = "成人票价为每人42元。";
  const child = "儿童票价为每人18元。";
  yield extra("secondary", "成人 票价", "成人票多少钱？", price, child, [intro, [child, intro, price, intro].join("\n")], 1);
  yield extra("shared-budget", "成人 票价", "成人票多少钱？", price, null, [
    pad(["场馆手册可在入口处领取。", "请妥善保管个人物品。"], 3200),
    pad(["乘坐直梯可前往顶层。", "临时展览的安排见馆内公告。"], 3200),
    [intro, price, intro].join("\n"),
  ], 2);
}
