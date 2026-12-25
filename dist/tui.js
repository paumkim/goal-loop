// @bun
// node_modules/ansi-regex/index.js
function ansiRegex({ onlyFirst = false } = {}) {
  const ST = "(?:\\u0007|\\u001B\\u005C|\\u009C)";
  const osc = `(?:(?:\\u001B\\]|\\u009D)[^\\u0007\\u001B\\u009C\\u009D]*${ST})`;
  const csi = "[\\u001B\\u009B][[\\]()#;?]*(?:\\d{1,4}(?:[;:]\\d{0,4})*)?[\\dA-PR-TZcf-nq-uy=><~]";
  const pattern = `${osc}|${csi}`;
  return new RegExp(pattern, onlyFirst ? undefined : "g");
}

// node_modules/strip-ansi/index.js
var regex = ansiRegex();
function stripAnsi(string) {
  if (typeof string !== "string") {
    throw new TypeError(`Expected a \`string\`, got \`${typeof string}\``);
  }
  return string.replace(regex, "");
}

// node_modules/get-east-asian-width/lookup-data.js
var ambiguousMinimalCodePoint = 161;
var ambiguousMaximumCodePoint = 1114109;
var ambiguousRanges = [161, 161, 164, 164, 167, 168, 170, 170, 173, 174, 176, 180, 182, 186, 188, 191, 198, 198, 208, 208, 215, 216, 222, 225, 230, 230, 232, 234, 236, 237, 240, 240, 242, 243, 247, 250, 252, 252, 254, 254, 257, 257, 273, 273, 275, 275, 283, 283, 294, 295, 299, 299, 305, 307, 312, 312, 319, 322, 324, 324, 328, 331, 333, 333, 338, 339, 358, 359, 363, 363, 462, 462, 464, 464, 466, 466, 468, 468, 470, 470, 472, 472, 474, 474, 476, 476, 593, 593, 609, 609, 708, 708, 711, 711, 713, 715, 717, 717, 720, 720, 728, 731, 733, 733, 735, 735, 768, 879, 913, 929, 931, 937, 945, 961, 963, 969, 1025, 1025, 1040, 1103, 1105, 1105, 8208, 8208, 8211, 8214, 8216, 8217, 8220, 8221, 8224, 8226, 8228, 8231, 8240, 8240, 8242, 8243, 8245, 8245, 8251, 8251, 8254, 8254, 8308, 8308, 8319, 8319, 8321, 8324, 8364, 8364, 8451, 8451, 8453, 8453, 8457, 8457, 8467, 8467, 8470, 8470, 8481, 8482, 8486, 8486, 8491, 8491, 8531, 8532, 8539, 8542, 8544, 8555, 8560, 8569, 8585, 8585, 8592, 8601, 8632, 8633, 8658, 8658, 8660, 8660, 8679, 8679, 8704, 8704, 8706, 8707, 8711, 8712, 8715, 8715, 8719, 8719, 8721, 8721, 8725, 8725, 8730, 8730, 8733, 8736, 8739, 8739, 8741, 8741, 8743, 8748, 8750, 8750, 8756, 8759, 8764, 8765, 8776, 8776, 8780, 8780, 8786, 8786, 8800, 8801, 8804, 8807, 8810, 8811, 8814, 8815, 8834, 8835, 8838, 8839, 8853, 8853, 8857, 8857, 8869, 8869, 8895, 8895, 8978, 8978, 9312, 9449, 9451, 9547, 9552, 9587, 9600, 9615, 9618, 9621, 9632, 9633, 9635, 9641, 9650, 9651, 9654, 9655, 9660, 9661, 9664, 9665, 9670, 9672, 9675, 9675, 9678, 9681, 9698, 9701, 9711, 9711, 9733, 9734, 9737, 9737, 9742, 9743, 9756, 9756, 9758, 9758, 9792, 9792, 9794, 9794, 9824, 9825, 9827, 9829, 9831, 9834, 9836, 9837, 9839, 9839, 9886, 9887, 9919, 9919, 9926, 9933, 9935, 9939, 9941, 9953, 9955, 9955, 9960, 9961, 9963, 9969, 9972, 9972, 9974, 9977, 9979, 9980, 9982, 9983, 10045, 10045, 10102, 10111, 11094, 11097, 12872, 12879, 57344, 63743, 65024, 65039, 65533, 65533, 127232, 127242, 127248, 127277, 127280, 127337, 127344, 127373, 127375, 127376, 127387, 127404, 917760, 917999, 983040, 1048573, 1048576, 1114109];
var fullwidthMinimalCodePoint = 12288;
var fullwidthMaximumCodePoint = 65510;
var fullwidthRanges = [12288, 12288, 65281, 65376, 65504, 65510];
var wideMinimalCodePoint = 4352;
var wideMaximumCodePoint = 262141;
var wideRanges = [4352, 4447, 8986, 8987, 9001, 9002, 9193, 9196, 9200, 9200, 9203, 9203, 9725, 9726, 9748, 9749, 9776, 9783, 9800, 9811, 9855, 9855, 9866, 9871, 9875, 9875, 9889, 9889, 9898, 9899, 9917, 9918, 9924, 9925, 9934, 9934, 9940, 9940, 9962, 9962, 9970, 9971, 9973, 9973, 9978, 9978, 9981, 9981, 9989, 9989, 9994, 9995, 10024, 10024, 10060, 10060, 10062, 10062, 10067, 10069, 10071, 10071, 10133, 10135, 10160, 10160, 10175, 10175, 11035, 11036, 11088, 11088, 11093, 11093, 11904, 11929, 11931, 12019, 12032, 12245, 12272, 12287, 12289, 12350, 12353, 12438, 12441, 12543, 12549, 12591, 12593, 12686, 12688, 12773, 12783, 12830, 12832, 12871, 12880, 42124, 42128, 42182, 43360, 43388, 44032, 55203, 63744, 64255, 65040, 65049, 65072, 65106, 65108, 65126, 65128, 65131, 94176, 94180, 94192, 94198, 94208, 101594, 101631, 101664, 101760, 101874, 101888, 102801, 102816, 102866, 110576, 110579, 110581, 110587, 110589, 110590, 110592, 110888, 110898, 110898, 110928, 110930, 110933, 110933, 110948, 110952, 110960, 111355, 119552, 119638, 119648, 119670, 126980, 126980, 127183, 127183, 127374, 127374, 127377, 127386, 127406, 127406, 127488, 127490, 127504, 127547, 127552, 127560, 127568, 127569, 127584, 127589, 127744, 127776, 127789, 127797, 127799, 127868, 127870, 127891, 127904, 127946, 127951, 127955, 127968, 127984, 127988, 127988, 127992, 128062, 128064, 128064, 128066, 128252, 128255, 128317, 128331, 128334, 128336, 128359, 128378, 128378, 128405, 128406, 128420, 128420, 128507, 128591, 128640, 128709, 128716, 128716, 128720, 128722, 128725, 128729, 128732, 128735, 128747, 128748, 128756, 128764, 128986, 128986, 128992, 129003, 129008, 129008, 129292, 129338, 129340, 129349, 129351, 129535, 129648, 129660, 129664, 129734, 129736, 129736, 129740, 129757, 129759, 129771, 129775, 129786, 131072, 196605, 196608, 262141];

// node_modules/get-east-asian-width/utilities.js
var isInRange = (ranges, codePoint) => {
  let low = 0;
  let high = Math.floor(ranges.length / 2) - 1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const i = mid * 2;
    if (codePoint < ranges[i]) {
      high = mid - 1;
    } else if (codePoint > ranges[i + 1]) {
      low = mid + 1;
    } else {
      return true;
    }
  }
  return false;
};

// node_modules/get-east-asian-width/lookup.js
var commonCjkCodePoint = 19968;
var [wideFastPathStart, wideFastPathEnd] = /* @__PURE__ */ findWideFastPathRange(wideRanges);
function findWideFastPathRange(ranges) {
  let fastPathStart = ranges[0];
  let fastPathEnd = ranges[1];
  for (let index = 0;index < ranges.length; index += 2) {
    const start = ranges[index];
    const end = ranges[index + 1];
    if (commonCjkCodePoint >= start && commonCjkCodePoint <= end) {
      return [start, end];
    }
    if (end - start > fastPathEnd - fastPathStart) {
      fastPathStart = start;
      fastPathEnd = end;
    }
  }
  return [fastPathStart, fastPathEnd];
}
var isAmbiguous = (codePoint) => {
  if (codePoint < ambiguousMinimalCodePoint || codePoint > ambiguousMaximumCodePoint) {
    return false;
  }
  return isInRange(ambiguousRanges, codePoint);
};
var isFullwidth = (codePoint) => {
  if (codePoint < fullwidthMinimalCodePoint || codePoint > fullwidthMaximumCodePoint) {
    return false;
  }
  return isInRange(fullwidthRanges, codePoint);
};
var isWide = (codePoint) => {
  if (codePoint >= wideFastPathStart && codePoint <= wideFastPathEnd) {
    return true;
  }
  if (codePoint < wideMinimalCodePoint || codePoint > wideMaximumCodePoint) {
    return false;
  }
  return isInRange(wideRanges, codePoint);
};

// node_modules/get-east-asian-width/index.js
function validate(codePoint) {
  if (!Number.isSafeInteger(codePoint)) {
    throw new TypeError(`Expected a code point, got \`${typeof codePoint}\`.`);
  }
}
function eastAsianWidth(codePoint, { ambiguousAsWide = false } = {}) {
  validate(codePoint);
  if (isFullwidth(codePoint) || isWide(codePoint) || ambiguousAsWide && isAmbiguous(codePoint)) {
    return 2;
  }
  return 1;
}

// node_modules/emoji-regex/index.mjs
var emoji_regex_default = () => {
  return /[#*0-9]\uFE0F?\u20E3|[\xA9\xAE\u203C\u2049\u2122\u2139\u2194-\u2199\u21A9\u21AA\u231A\u231B\u2328\u23CF\u23ED-\u23EF\u23F1\u23F2\u23F8-\u23FA\u24C2\u25AA\u25AB\u25B6\u25C0\u25FB\u25FC\u25FE\u2600-\u2604\u260E\u2611\u2614\u2615\u2618\u2620\u2622\u2623\u2626\u262A\u262E\u262F\u2638-\u263A\u2640\u2642\u2648-\u2653\u265F\u2660\u2663\u2665\u2666\u2668\u267B\u267E\u267F\u2692\u2694-\u2697\u2699\u269B\u269C\u26A0\u26A7\u26AA\u26B0\u26B1\u26BD\u26BE\u26C4\u26C8\u26CF\u26D1\u26E9\u26F0-\u26F5\u26F7\u26F8\u26FA\u2702\u2708\u2709\u270F\u2712\u2714\u2716\u271D\u2721\u2733\u2734\u2744\u2747\u2757\u2763\u27A1\u2934\u2935\u2B05-\u2B07\u2B1B\u2B1C\u2B55\u3030\u303D\u3297\u3299]\uFE0F?|[\u261D\u270C\u270D](?:\uD83C[\uDFFB-\uDFFF]|\uFE0F)?|[\u270A\u270B](?:\uD83C[\uDFFB-\uDFFF])?|[\u23E9-\u23EC\u23F0\u23F3\u25FD\u2693\u26A1\u26AB\u26C5\u26CE\u26D4\u26EA\u26FD\u2705\u2728\u274C\u274E\u2753-\u2755\u2795-\u2797\u27B0\u27BF\u2B50]|\u26D3\uFE0F?(?:\u200D\uD83D\uDCA5)?|\u26F9(?:\uD83C[\uDFFB-\uDFFF]|\uFE0F)?(?:\u200D[\u2640\u2642]\uFE0F?)?|\u2764\uFE0F?(?:\u200D(?:\uD83D\uDD25|\uD83E\uDE79))?|\uD83C(?:[\uDC04\uDD70\uDD71\uDD7E\uDD7F\uDE02\uDE37\uDF21\uDF24-\uDF2C\uDF36\uDF7D\uDF96\uDF97\uDF99-\uDF9B\uDF9E\uDF9F\uDFCD\uDFCE\uDFD4-\uDFDF\uDFF5\uDFF7]\uFE0F?|[\uDF85\uDFC2\uDFC7](?:\uD83C[\uDFFB-\uDFFF])?|[\uDFC4\uDFCA](?:\uD83C[\uDFFB-\uDFFF])?(?:\u200D[\u2640\u2642]\uFE0F?)?|[\uDFCB\uDFCC](?:\uD83C[\uDFFB-\uDFFF]|\uFE0F)?(?:\u200D[\u2640\u2642]\uFE0F?)?|[\uDCCF\uDD8E\uDD91-\uDD9A\uDE01\uDE1A\uDE2F\uDE32-\uDE36\uDE38-\uDE3A\uDE50\uDE51\uDF00-\uDF20\uDF2D-\uDF35\uDF37-\uDF43\uDF45-\uDF4A\uDF4C-\uDF7C\uDF7E-\uDF84\uDF86-\uDF93\uDFA0-\uDFC1\uDFC5\uDFC6\uDFC8\uDFC9\uDFCF-\uDFD3\uDFE0-\uDFF0\uDFF8-\uDFFF]|\uDDE6\uD83C[\uDDE8-\uDDEC\uDDEE\uDDF1\uDDF2\uDDF4\uDDF6-\uDDFA\uDDFC\uDDFD\uDDFF]|\uDDE7\uD83C[\uDDE6\uDDE7\uDDE9-\uDDEF\uDDF1-\uDDF4\uDDF6-\uDDF9\uDDFB\uDDFC\uDDFE\uDDFF]|\uDDE8\uD83C[\uDDE6\uDDE8\uDDE9\uDDEB-\uDDEE\uDDF0-\uDDF7\uDDFA-\uDDFF]|\uDDE9\uD83C[\uDDEA\uDDEC\uDDEF\uDDF0\uDDF2\uDDF4\uDDFF]|\uDDEA\uD83C[\uDDE6\uDDE8\uDDEA\uDDEC\uDDED\uDDF7-\uDDFA]|\uDDEB\uD83C[\uDDEE-\uDDF0\uDDF2\uDDF4\uDDF7]|\uDDEC\uD83C[\uDDE6\uDDE7\uDDE9-\uDDEE\uDDF1-\uDDF3\uDDF5-\uDDFA\uDDFC\uDDFE]|\uDDED\uD83C[\uDDF0\uDDF2\uDDF3\uDDF7\uDDF9\uDDFA]|\uDDEE\uD83C[\uDDE8-\uDDEA\uDDF1-\uDDF4\uDDF6-\uDDF9]|\uDDEF\uD83C[\uDDEA\uDDF2\uDDF4\uDDF5]|\uDDF0\uD83C[\uDDEA\uDDEC-\uDDEE\uDDF2\uDDF3\uDDF5\uDDF7\uDDFC\uDDFE\uDDFF]|\uDDF1\uD83C[\uDDE6-\uDDE8\uDDEE\uDDF0\uDDF7-\uDDFB\uDDFE]|\uDDF2\uD83C[\uDDE6\uDDE8-\uDDED\uDDF0-\uDDFF]|\uDDF3\uD83C[\uDDE6\uDDE8\uDDEA-\uDDEC\uDDEE\uDDF1\uDDF4\uDDF5\uDDF7\uDDFA\uDDFF]|\uDDF4\uD83C\uDDF2|\uDDF5\uD83C[\uDDE6\uDDEA-\uDDED\uDDF0-\uDDF3\uDDF7-\uDDF9\uDDFC\uDDFE]|\uDDF6\uD83C\uDDE6|\uDDF7\uD83C[\uDDEA\uDDF4\uDDF8\uDDFA\uDDFC]|\uDDF8\uD83C[\uDDE6-\uDDEA\uDDEC-\uDDF4\uDDF7-\uDDF9\uDDFB\uDDFD-\uDDFF]|\uDDF9\uD83C[\uDDE6\uDDE8\uDDE9\uDDEB-\uDDED\uDDEF-\uDDF4\uDDF7\uDDF9\uDDFB\uDDFC\uDDFF]|\uDDFA\uD83C[\uDDE6\uDDEC\uDDF2\uDDF3\uDDF8\uDDFE\uDDFF]|\uDDFB\uD83C[\uDDE6\uDDE8\uDDEA\uDDEC\uDDEE\uDDF3\uDDFA]|\uDDFC\uD83C[\uDDEB\uDDF8]|\uDDFD\uD83C\uDDF0|\uDDFE\uD83C[\uDDEA\uDDF9]|\uDDFF\uD83C[\uDDE6\uDDF2\uDDFC]|\uDF44(?:\u200D\uD83D\uDFEB)?|\uDF4B(?:\u200D\uD83D\uDFE9)?|\uDFC3(?:\uD83C[\uDFFB-\uDFFF])?(?:\u200D(?:[\u2640\u2642]\uFE0F?(?:\u200D\u27A1\uFE0F?)?|\u27A1\uFE0F?))?|\uDFF3\uFE0F?(?:\u200D(?:\u26A7\uFE0F?|\uD83C\uDF08))?|\uDFF4(?:\u200D\u2620\uFE0F?|\uDB40\uDC67\uDB40\uDC62\uDB40(?:\uDC65\uDB40\uDC6E\uDB40\uDC67|\uDC73\uDB40\uDC63\uDB40\uDC74|\uDC77\uDB40\uDC6C\uDB40\uDC73)\uDB40\uDC7F)?)|\uD83D(?:[\uDC3F\uDCFD\uDD49\uDD4A\uDD6F\uDD70\uDD73\uDD76-\uDD79\uDD87\uDD8A-\uDD8D\uDDA5\uDDA8\uDDB1\uDDB2\uDDBC\uDDC2-\uDDC4\uDDD1-\uDDD3\uDDDC-\uDDDE\uDDE1\uDDE3\uDDE8\uDDEF\uDDF3\uDDFA\uDECB\uDECD-\uDECF\uDEE0-\uDEE5\uDEE9\uDEF0\uDEF3]\uFE0F?|[\uDC42\uDC43\uDC46-\uDC50\uDC66\uDC67\uDC6B-\uDC6D\uDC72\uDC74-\uDC76\uDC78\uDC7C\uDC83\uDC85\uDC8F\uDC91\uDCAA\uDD7A\uDD95\uDD96\uDE4C\uDE4F\uDEC0\uDECC](?:\uD83C[\uDFFB-\uDFFF])?|[\uDC6E-\uDC71\uDC73\uDC77\uDC81\uDC82\uDC86\uDC87\uDE45-\uDE47\uDE4B\uDE4D\uDE4E\uDEA3\uDEB4\uDEB5](?:\uD83C[\uDFFB-\uDFFF])?(?:\u200D[\u2640\u2642]\uFE0F?)?|[\uDD74\uDD90](?:\uD83C[\uDFFB-\uDFFF]|\uFE0F)?|[\uDC00-\uDC07\uDC09-\uDC14\uDC16-\uDC25\uDC27-\uDC3A\uDC3C-\uDC3E\uDC40\uDC44\uDC45\uDC51-\uDC65\uDC6A\uDC79-\uDC7B\uDC7D-\uDC80\uDC84\uDC88-\uDC8E\uDC90\uDC92-\uDCA9\uDCAB-\uDCFC\uDCFF-\uDD3D\uDD4B-\uDD4E\uDD50-\uDD67\uDDA4\uDDFB-\uDE2D\uDE2F-\uDE34\uDE37-\uDE41\uDE43\uDE44\uDE48-\uDE4A\uDE80-\uDEA2\uDEA4-\uDEB3\uDEB7-\uDEBF\uDEC1-\uDEC5\uDED0-\uDED2\uDED5-\uDED8\uDEDC-\uDEDF\uDEEB\uDEEC\uDEF4-\uDEFC\uDFE0-\uDFEB\uDFF0]|\uDC08(?:\u200D\u2B1B)?|\uDC15(?:\u200D\uD83E\uDDBA)?|\uDC26(?:\u200D(?:\u2B1B|\uD83D\uDD25))?|\uDC3B(?:\u200D\u2744\uFE0F?)?|\uDC41\uFE0F?(?:\u200D\uD83D\uDDE8\uFE0F?)?|\uDC68(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D\uD83D(?:\uDC8B\u200D\uD83D)?\uDC68|\uD83C[\uDF3E\uDF73\uDF7C\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDC68\uDC69]\u200D\uD83D(?:\uDC66(?:\u200D\uD83D\uDC66)?|\uDC67(?:\u200D\uD83D[\uDC66\uDC67])?)|[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC66(?:\u200D\uD83D\uDC66)?|\uDC67(?:\u200D\uD83D[\uDC66\uDC67])?)|\uD83E(?:[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3]))|\uD83C(?:\uDFFB(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D\uD83D(?:\uDC8B\u200D\uD83D)?\uDC68\uD83C[\uDFFB-\uDFFF]|\uD83C[\uDF3E\uDF73\uDF7C\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC30\u200D\uD83D\uDC68\uD83C[\uDFFC-\uDFFF])|\uD83E(?:[\uDD1D\uDEEF]\u200D\uD83D\uDC68\uD83C[\uDFFC-\uDFFF]|[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3])))?|\uDFFC(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D\uD83D(?:\uDC8B\u200D\uD83D)?\uDC68\uD83C[\uDFFB-\uDFFF]|\uD83C[\uDF3E\uDF73\uDF7C\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC30\u200D\uD83D\uDC68\uD83C[\uDFFB\uDFFD-\uDFFF])|\uD83E(?:[\uDD1D\uDEEF]\u200D\uD83D\uDC68\uD83C[\uDFFB\uDFFD-\uDFFF]|[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3])))?|\uDFFD(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D\uD83D(?:\uDC8B\u200D\uD83D)?\uDC68\uD83C[\uDFFB-\uDFFF]|\uD83C[\uDF3E\uDF73\uDF7C\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC30\u200D\uD83D\uDC68\uD83C[\uDFFB\uDFFC\uDFFE\uDFFF])|\uD83E(?:[\uDD1D\uDEEF]\u200D\uD83D\uDC68\uD83C[\uDFFB\uDFFC\uDFFE\uDFFF]|[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3])))?|\uDFFE(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D\uD83D(?:\uDC8B\u200D\uD83D)?\uDC68\uD83C[\uDFFB-\uDFFF]|\uD83C[\uDF3E\uDF73\uDF7C\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC30\u200D\uD83D\uDC68\uD83C[\uDFFB-\uDFFD\uDFFF])|\uD83E(?:[\uDD1D\uDEEF]\u200D\uD83D\uDC68\uD83C[\uDFFB-\uDFFD\uDFFF]|[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3])))?|\uDFFF(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D\uD83D(?:\uDC8B\u200D\uD83D)?\uDC68\uD83C[\uDFFB-\uDFFF]|\uD83C[\uDF3E\uDF73\uDF7C\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC30\u200D\uD83D\uDC68\uD83C[\uDFFB-\uDFFE])|\uD83E(?:[\uDD1D\uDEEF]\u200D\uD83D\uDC68\uD83C[\uDFFB-\uDFFE]|[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3])))?))?|\uDC69(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D\uD83D(?:\uDC8B\u200D\uD83D)?[\uDC68\uDC69]|\uD83C[\uDF3E\uDF73\uDF7C\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC66(?:\u200D\uD83D\uDC66)?|\uDC67(?:\u200D\uD83D[\uDC66\uDC67])?|\uDC69\u200D\uD83D(?:\uDC66(?:\u200D\uD83D\uDC66)?|\uDC67(?:\u200D\uD83D[\uDC66\uDC67])?))|\uD83E(?:[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3]))|\uD83C(?:\uDFFB(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D\uD83D(?:[\uDC68\uDC69]|\uDC8B\u200D\uD83D[\uDC68\uDC69])\uD83C[\uDFFB-\uDFFF]|\uD83C[\uDF3E\uDF73\uDF7C\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC30\u200D\uD83D\uDC69\uD83C[\uDFFC-\uDFFF])|\uD83E(?:[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3]|\uDD1D\u200D\uD83D[\uDC68\uDC69]\uD83C[\uDFFC-\uDFFF]|\uDEEF\u200D\uD83D\uDC69\uD83C[\uDFFC-\uDFFF])))?|\uDFFC(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D\uD83D(?:[\uDC68\uDC69]|\uDC8B\u200D\uD83D[\uDC68\uDC69])\uD83C[\uDFFB-\uDFFF]|\uD83C[\uDF3E\uDF73\uDF7C\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC30\u200D\uD83D\uDC69\uD83C[\uDFFB\uDFFD-\uDFFF])|\uD83E(?:[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3]|\uDD1D\u200D\uD83D[\uDC68\uDC69]\uD83C[\uDFFB\uDFFD-\uDFFF]|\uDEEF\u200D\uD83D\uDC69\uD83C[\uDFFB\uDFFD-\uDFFF])))?|\uDFFD(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D\uD83D(?:[\uDC68\uDC69]|\uDC8B\u200D\uD83D[\uDC68\uDC69])\uD83C[\uDFFB-\uDFFF]|\uD83C[\uDF3E\uDF73\uDF7C\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC30\u200D\uD83D\uDC69\uD83C[\uDFFB\uDFFC\uDFFE\uDFFF])|\uD83E(?:[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3]|\uDD1D\u200D\uD83D[\uDC68\uDC69]\uD83C[\uDFFB\uDFFC\uDFFE\uDFFF]|\uDEEF\u200D\uD83D\uDC69\uD83C[\uDFFB\uDFFC\uDFFE\uDFFF])))?|\uDFFE(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D\uD83D(?:[\uDC68\uDC69]|\uDC8B\u200D\uD83D[\uDC68\uDC69])\uD83C[\uDFFB-\uDFFF]|\uD83C[\uDF3E\uDF73\uDF7C\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC30\u200D\uD83D\uDC69\uD83C[\uDFFB-\uDFFD\uDFFF])|\uD83E(?:[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3]|\uDD1D\u200D\uD83D[\uDC68\uDC69]\uD83C[\uDFFB-\uDFFD\uDFFF]|\uDEEF\u200D\uD83D\uDC69\uD83C[\uDFFB-\uDFFD\uDFFF])))?|\uDFFF(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D\uD83D(?:[\uDC68\uDC69]|\uDC8B\u200D\uD83D[\uDC68\uDC69])\uD83C[\uDFFB-\uDFFF]|\uD83C[\uDF3E\uDF73\uDF7C\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC30\u200D\uD83D\uDC69\uD83C[\uDFFB-\uDFFE])|\uD83E(?:[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3]|\uDD1D\u200D\uD83D[\uDC68\uDC69]\uD83C[\uDFFB-\uDFFE]|\uDEEF\u200D\uD83D\uDC69\uD83C[\uDFFB-\uDFFE])))?))?|\uDD75(?:\uD83C[\uDFFB-\uDFFF]|\uFE0F)?(?:\u200D[\u2640\u2642]\uFE0F?)?|\uDE2E(?:\u200D\uD83D\uDCA8)?|\uDE35(?:\u200D\uD83D\uDCAB)?|\uDE36(?:\u200D\uD83C\uDF2B\uFE0F?)?|\uDE42(?:\u200D[\u2194\u2195]\uFE0F?)?|\uDEB6(?:\uD83C[\uDFFB-\uDFFF])?(?:\u200D(?:[\u2640\u2642]\uFE0F?(?:\u200D\u27A1\uFE0F?)?|\u27A1\uFE0F?))?)|\uD83E(?:[\uDD0C\uDD0F\uDD18-\uDD1F\uDD30-\uDD34\uDD36\uDD77\uDDB5\uDDB6\uDDBB\uDDD2\uDDD3\uDDD5\uDEC3-\uDEC5\uDEF0\uDEF2-\uDEF8](?:\uD83C[\uDFFB-\uDFFF])?|[\uDD26\uDD35\uDD37-\uDD39\uDD3C-\uDD3E\uDDB8\uDDB9\uDDCD\uDDCF\uDDD4\uDDD6-\uDDDD](?:\uD83C[\uDFFB-\uDFFF])?(?:\u200D[\u2640\u2642]\uFE0F?)?|[\uDDDE\uDDDF](?:\u200D[\u2640\u2642]\uFE0F?)?|[\uDD0D\uDD0E\uDD10-\uDD17\uDD20-\uDD25\uDD27-\uDD2F\uDD3A\uDD3F-\uDD45\uDD47-\uDD76\uDD78-\uDDB4\uDDB7\uDDBA\uDDBC-\uDDCC\uDDD0\uDDE0-\uDDFF\uDE70-\uDE7C\uDE80-\uDE8A\uDE8E-\uDEC2\uDEC6\uDEC8\uDECD-\uDEDC\uDEDF-\uDEEA\uDEEF]|\uDDCE(?:\uD83C[\uDFFB-\uDFFF])?(?:\u200D(?:[\u2640\u2642]\uFE0F?(?:\u200D\u27A1\uFE0F?)?|\u27A1\uFE0F?))?|\uDDD1(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\uD83C[\uDF3E\uDF73\uDF7C\uDF84\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uD83E(?:[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3\uDE70]|\uDD1D\u200D\uD83E\uDDD1|\uDDD1\u200D\uD83E\uDDD2(?:\u200D\uD83E\uDDD2)?|\uDDD2(?:\u200D\uD83E\uDDD2)?))|\uD83C(?:\uDFFB(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D(?:\uD83D\uDC8B\u200D)?\uD83E\uDDD1\uD83C[\uDFFC-\uDFFF]|\uD83C[\uDF3E\uDF73\uDF7C\uDF84\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC30\u200D\uD83E\uDDD1\uD83C[\uDFFC-\uDFFF])|\uD83E(?:[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3\uDE70]|\uDD1D\u200D\uD83E\uDDD1\uD83C[\uDFFB-\uDFFF]|\uDEEF\u200D\uD83E\uDDD1\uD83C[\uDFFC-\uDFFF])))?|\uDFFC(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D(?:\uD83D\uDC8B\u200D)?\uD83E\uDDD1\uD83C[\uDFFB\uDFFD-\uDFFF]|\uD83C[\uDF3E\uDF73\uDF7C\uDF84\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC30\u200D\uD83E\uDDD1\uD83C[\uDFFB\uDFFD-\uDFFF])|\uD83E(?:[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3\uDE70]|\uDD1D\u200D\uD83E\uDDD1\uD83C[\uDFFB-\uDFFF]|\uDEEF\u200D\uD83E\uDDD1\uD83C[\uDFFB\uDFFD-\uDFFF])))?|\uDFFD(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D(?:\uD83D\uDC8B\u200D)?\uD83E\uDDD1\uD83C[\uDFFB\uDFFC\uDFFE\uDFFF]|\uD83C[\uDF3E\uDF73\uDF7C\uDF84\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC30\u200D\uD83E\uDDD1\uD83C[\uDFFB\uDFFC\uDFFE\uDFFF])|\uD83E(?:[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3\uDE70]|\uDD1D\u200D\uD83E\uDDD1\uD83C[\uDFFB-\uDFFF]|\uDEEF\u200D\uD83E\uDDD1\uD83C[\uDFFB\uDFFC\uDFFE\uDFFF])))?|\uDFFE(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D(?:\uD83D\uDC8B\u200D)?\uD83E\uDDD1\uD83C[\uDFFB-\uDFFD\uDFFF]|\uD83C[\uDF3E\uDF73\uDF7C\uDF84\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC30\u200D\uD83E\uDDD1\uD83C[\uDFFB-\uDFFD\uDFFF])|\uD83E(?:[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3\uDE70]|\uDD1D\u200D\uD83E\uDDD1\uD83C[\uDFFB-\uDFFF]|\uDEEF\u200D\uD83E\uDDD1\uD83C[\uDFFB-\uDFFD\uDFFF])))?|\uDFFF(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D(?:\uD83D\uDC8B\u200D)?\uD83E\uDDD1\uD83C[\uDFFB-\uDFFE]|\uD83C[\uDF3E\uDF73\uDF7C\uDF84\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC30\u200D\uD83E\uDDD1\uD83C[\uDFFB-\uDFFE])|\uD83E(?:[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3\uDE70]|\uDD1D\u200D\uD83E\uDDD1\uD83C[\uDFFB-\uDFFF]|\uDEEF\u200D\uD83E\uDDD1\uD83C[\uDFFB-\uDFFE])))?))?|\uDEF1(?:\uD83C(?:\uDFFB(?:\u200D\uD83E\uDEF2\uD83C[\uDFFC-\uDFFF])?|\uDFFC(?:\u200D\uD83E\uDEF2\uD83C[\uDFFB\uDFFD-\uDFFF])?|\uDFFD(?:\u200D\uD83E\uDEF2\uD83C[\uDFFB\uDFFC\uDFFE\uDFFF])?|\uDFFE(?:\u200D\uD83E\uDEF2\uD83C[\uDFFB-\uDFFD\uDFFF])?|\uDFFF(?:\u200D\uD83E\uDEF2\uD83C[\uDFFB-\uDFFE])?))?)/g;
};

// node_modules/string-width/index.js
var segmenter = new Intl.Segmenter;
var defaultIgnorableCodePointRegex = /^\p{Default_Ignorable_Code_Point}$/u;
function stringWidth(string, options = {}) {
  if (typeof string !== "string" || string.length === 0) {
    return 0;
  }
  const {
    ambiguousIsNarrow = true,
    countAnsiEscapeCodes = false
  } = options;
  if (!countAnsiEscapeCodes) {
    string = stripAnsi(string);
  }
  if (string.length === 0) {
    return 0;
  }
  let width = 0;
  const eastAsianWidthOptions = { ambiguousAsWide: !ambiguousIsNarrow };
  for (const { segment: character } of segmenter.segment(string)) {
    const codePoint = character.codePointAt(0);
    if (codePoint <= 31 || codePoint >= 127 && codePoint <= 159) {
      continue;
    }
    if (codePoint >= 8203 && codePoint <= 8207 || codePoint === 65279) {
      continue;
    }
    if (codePoint >= 768 && codePoint <= 879 || codePoint >= 6832 && codePoint <= 6911 || codePoint >= 7616 && codePoint <= 7679 || codePoint >= 8400 && codePoint <= 8447 || codePoint >= 65056 && codePoint <= 65071) {
      continue;
    }
    if (codePoint >= 55296 && codePoint <= 57343) {
      continue;
    }
    if (codePoint >= 65024 && codePoint <= 65039) {
      continue;
    }
    if (defaultIgnorableCodePointRegex.test(character)) {
      continue;
    }
    if (emoji_regex_default().test(character)) {
      width += 2;
      continue;
    }
    width += eastAsianWidth(codePoint, eastAsianWidthOptions);
  }
  return width;
}

// src/core/foundation/text-boundary.ts
var isHighSurrogate = (code) => code >= 55296 && code <= 56319;
var clampIndex = (value, max, fallback) => Number.isFinite(value) ? Math.max(0, Math.min(max, Math.floor(value))) : fallback;
function safeCutIndex(text, cut) {
  let at = clampIndex(cut, text.length, 0);
  while (isHighSurrogate(text.charCodeAt(at - 1)))
    at--;
  return at;
}

// src/core/ui/format.ts
var TEXT_MEMO_LIMIT = 4096;
function memoizeBounded(fn, limit) {
  const cache = new Map;
  const memo = (arg) => {
    const hit = cache.get(arg);
    if (hit !== undefined)
      return hit.value;
    const result = fn(arg);
    if (cache.size < limit)
      cache.set(arg, { value: result });
    return result;
  };
  memo.size = () => cache.size;
  memo.clear = () => {
    cache.clear();
  };
  return memo;
}
var normalizeConditionText = memoizeBounded((value) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim(), TEXT_MEMO_LIMIT);
var cellWidth = memoizeBounded((text) => stringWidth(text), TEXT_MEMO_LIMIT);
var segmenter2 = new Intl.Segmenter("en", { granularity: "grapheme" });
var truncateCache = new Map;

// src/tui/intent.ts
var AGENT_ICONS = {
  thinking: { nerd: "\uDB81\uDEA9", ascii: "*", label: "Thinking" },
  reading: { nerd: "\uDB80\uDE1E", ascii: "?", label: "Reading" },
  writing: { nerd: "\uDB80\uDFEB", ascii: "~", label: "Editing" },
  executing: { nerd: "\uF489", ascii: "$", label: "Running" },
  web: { nerd: "\uDB81\uDD9F", ascii: "@", label: "Fetching" },
  memory: { nerd: "\uDB80\uDEDA", ascii: "#", label: "Context" },
  waiting: { nerd: "\uDB80\uDFE4", ascii: "!", label: "Approval" },
  done: { nerd: "\uDB80\uDD2C", ascii: "+", label: "Done" },
  error: { nerd: "\uDB80\uDD56", ascii: "x", label: "Failed" },
  delegating: { nerd: "\uF0C0", ascii: "&", label: "Delegating" }
};
var READ = /read|grep|find|ls|cat|glob|inspect/;
var WRITE = /write|edit|patch|replace|create|delete/;
var EXEC = /bash|exec|run|shell|test|build/;
var WEB = /web|search|fetch|curl|http|scrape/;
var MEMORY = /memory|rag|embed|compact|history/;
var DELEGATE = /task|subagent|delegate|spawn|agent/;
var resolveToolIntent = (toolName) => {
  const name = typeof toolName === "string" ? toolName.toLowerCase() : "";
  if (DELEGATE.test(name))
    return "delegating";
  if (READ.test(name))
    return "reading";
  if (WRITE.test(name))
    return "writing";
  if (EXEC.test(name))
    return "executing";
  if (WEB.test(name))
    return "web";
  if (MEMORY.test(name))
    return "memory";
  return "thinking";
};
var intentGlyph = (intent, ascii = false) => (AGENT_ICONS[intent] ?? AGENT_ICONS.thinking)[ascii ? "ascii" : "nerd"];
var withIntentGlyph = (text, intent, ascii = false) => ({
  glyph: intentGlyph(intent, ascii),
  rest: text.slice(1)
});
var intentWord = (intent) => (AGENT_ICONS[intent] ?? AGENT_ICONS.thinking).label.toLowerCase();
var activityBadgeCells = (intent) => cellWidth(` ${intentWord(intent)} `);
var intentAccent = (intent) => {
  switch (intent) {
    case "reading":
    case "web":
    case "delegating":
      return "info";
    case "writing":
    case "executing":
    case "waiting":
      return "warning";
    case "done":
      return "success";
    case "error":
      return "error";
    default:
      return "muted";
  }
};
var NO_ACTIVITY = { calls: {}, notice: undefined };
var applyIntentSignal = (map, signal) => {
  const current = map[signal.sessionID] ?? NO_ACTIVITY;
  let next;
  switch (signal.type) {
    case "tool-input":
      next = { calls: { ...current.calls, [signal.callID]: resolveToolIntent(signal.name) }, notice: undefined };
      break;
    case "tool-progress":
      next = signal.callID in current.calls ? current : { calls: { ...current.calls, [signal.callID]: "executing" }, notice: current.notice };
      break;
    case "tool-success": {
      if (!(signal.callID in current.calls)) {
        next = current;
        break;
      }
      const calls = { ...current.calls };
      delete calls[signal.callID];
      next = { calls, notice: current.notice };
      break;
    }
    case "tool-failed": {
      const calls = { ...current.calls };
      delete calls[signal.callID];
      next = { calls, notice: "error" };
      break;
    }
    case "permission-asked":
      next = { calls: current.calls, notice: "waiting" };
      break;
    case "permission-replied":
      next = current.notice === "waiting" ? { calls: current.calls, notice: undefined } : current;
      break;
    case "execution-started":
      next = { calls: {}, notice: "thinking" };
      break;
    case "execution-succeeded":
      next = { calls: {}, notice: "done" };
      break;
    case "execution-failed":
      next = { calls: {}, notice: "error" };
      break;
    case "execution-interrupted":
      next = NO_ACTIVITY;
      break;
  }
  if (next === current)
    return map;
  if (next.notice === undefined && Object.keys(next.calls).length === 0) {
    if (!(signal.sessionID in map))
      return map;
    const pruned = { ...map };
    delete pruned[signal.sessionID];
    return pruned;
  }
  return { ...map, [signal.sessionID]: next };
};
var intentForActivity = (activity) => {
  if (!activity)
    return;
  if (activity.notice)
    return activity.notice;
  const ids = Object.keys(activity.calls);
  const newest = ids[ids.length - 1];
  return newest === undefined ? undefined : activity.calls[newest];
};
var INTENT_TTL_MS = 4000;
var fadeNotice = (map, sessionID) => {
  const current = map[sessionID];
  if (current === undefined || current.notice === undefined)
    return map;
  if (Object.keys(current.calls).length === 0) {
    const pruned = { ...map };
    delete pruned[sessionID];
    return pruned;
  }
  return { ...map, [sessionID]: { calls: current.calls, notice: undefined } };
};
var pruneActivityMapToKnownSessions = (map, knownSessions) => {
  let pruned;
  for (const sessionID of Object.keys(map)) {
    if (sessionID in knownSessions)
      continue;
    pruned ??= { ...map };
    delete pruned[sessionID];
  }
  return pruned ?? map;
};
var NOTICE_SIGNALS = new Set([
  "permission-asked",
  "execution-started",
  "execution-succeeded",
  "execution-failed",
  "tool-failed"
]);
// src/tui/app.tsx
import { Plugin } from "@opencode/plugin/tui";
import { createSignal as createSignal2 } from "solid-js";

// src/core/foundation/record.ts
var isRecord = (value) => {
  try {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  } catch {
    return false;
  }
};
var isArray = (value) => {
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
};
// src/core/provider/classify.ts
var FREE_USAGE_CODE = String.raw`freeusage(?:limit|error)(?:error)?`;
var QUOTA_CODE = new RegExp(String.raw`\b(?:(?:rate|tpm|usage|free|request)[_-]*)+(?:limit|quota)(?:[_-]*(?:error|exceeded|reached|hit|exhausted))*\b|\b${FREE_USAGE_CODE}\b|\btoo[_-]*many[_-]*requests\b|\bquota[_-]*(?:exceeded|reached|exhausted)\b|\binsufficient[_-]*quota\b`, "i");
var FREE_USAGE_ERROR = new RegExp(String.raw`\b${FREE_USAGE_CODE}\b|\bfree[\s_-]*usage[\s_-]*limit[\s_-]*error\b`, "i");
// src/core/errors/index.ts
function safeText(value) {
  try {
    return String(value);
  } catch {
    return "[unprintable value]";
  }
}
function errorMessage(error) {
  try {
    if (error instanceof Error)
      return safeText(error.message);
    if (isRecord(error) && "message" in error)
      return safeText(error.message);
    return safeText(error);
  } catch {
    return "[unprintable value]";
  }
}
function errorSignature(error) {
  return safeText(error);
}

// src/core/telemetry/file-log.ts
import { appendFileSync, closeSync, mkdirSync, openSync, readSync, renameSync, statSync } from "fs";
import { dirname } from "path";
var FILE_LOG_MAX_BYTES = 5 * 1024 * 1024;
function safeStringify(value) {
  const seen = new Set;
  const encode = (entry) => {
    if (typeof entry === "bigint")
      return JSON.stringify(entry.toString());
    if (typeof entry === "object" && entry !== null) {
      if (!isArray(entry) && !isRecord(entry))
        return;
      if (entry instanceof Error)
        return JSON.stringify({ name: entry.name, message: entry.message });
      const toJSON = entry.toJSON;
      if (typeof toJSON === "function") {
        try {
          return encode(toJSON.call(entry));
        } catch {
          return;
        }
      }
      if (seen.has(entry))
        return JSON.stringify("[circular]");
      seen.add(entry);
      if (isArray(entry)) {
        const parts = [];
        for (const item of entry)
          parts.push(encode(item) ?? "null");
        seen.delete(entry);
        return `[${parts.join(",")}]`;
      }
      const parts = [];
      for (const [key, nested] of Object.entries(entry)) {
        const encoded = encode(nested);
        if (encoded !== undefined)
          parts.push(`${JSON.stringify(key)}:${encoded}`);
      }
      seen.delete(entry);
      return `{${parts.join(",")}}`;
    }
    return JSON.stringify(entry);
  };
  try {
    return encode(value);
  } catch {
    return;
  }
}
function tailNeedsSeparator(file) {
  let handle;
  try {
    handle = openSync(file, "r");
    const size = statSync(file).size;
    if (size === 0)
      return false;
    const last = Buffer.alloc(1);
    readSync(handle, last, 0, 1, size - 1);
    return last[0] !== 10;
  } catch {
    return false;
  } finally {
    if (handle !== undefined) {
      try {
        closeSync(handle);
      } catch {}
    }
  }
}
function rotateIfNeeded(file, maxBytes) {
  try {
    if (statSync(file).size > maxBytes)
      renameSync(file, `${file}.1`);
  } catch {}
}
function withFileSink(base, file, options = {}) {
  const target = file?.trim();
  if (!target)
    return base;
  const now = options.now ?? Date.now;
  const maxBytes = options.maxBytes ?? FILE_LOG_MAX_BYTES;
  let lastWriteFailure;
  const warnWriteFailureOnce = (error) => {
    const signature = errorSignature(error);
    if (lastWriteFailure === signature)
      return;
    lastWriteFailure = signature;
    try {
      base.warn("goal log file write failed; lines will not be recorded", { file: target, error: signature });
    } catch {}
  };
  const write = (level, message, value) => {
    try {
      rotateIfNeeded(target, maxBytes);
      const line = safeStringify({ ts: new Date(now()).toISOString(), level, message, ...value !== undefined ? { data: value } : {} }) ?? safeStringify({ ts: new Date(now()).toISOString(), level, message, data: "[unserializable]" });
      const payload = `${tailNeedsSeparator(target) ? `
` : ""}${line}
`;
      try {
        appendFileSync(target, payload);
      } catch {
        mkdirSync(dirname(target), { recursive: true });
        appendFileSync(target, tailNeedsSeparator(target) ? `
${line}
` : payload);
      }
      lastWriteFailure = undefined;
    } catch (error) {
      warnWriteFailureOnce(error);
    }
  };
  return {
    ...base.debug ? {
      debug: (message, value) => {
        base.debug?.(message, value);
        write("debug", message, value);
      }
    } : {},
    info: (message, value) => {
      base.info(message, value);
      write("info", message, value);
    },
    warn: (message, value) => {
      base.warn(message, value);
      write("warn", message, value);
    },
    error: (message, value) => {
      base.error(message, value);
      write("error", message, value);
    }
  };
}

// src/tui/constants.ts
var TOAST_ERROR_MS = 5000;
var TOAST_WARNING_MS = 8000;
var TOAST_NOTICE_MS = 4000;

// src/core/errors/user-facing.ts
var USER_ERROR_MAX_LENGTH = 200;
var STACK_FRAME = /^\s*at\s+/;
var ERROR_PREFIX = /^(?:[A-Za-z][A-Za-z0-9]*Error):\s*/;
var NULLISH = new Set(["null", "undefined", "[object Object]", "[unprintable value]"]);
var SYSTEM_PHRASES = [
  [/^ENOENT\b/, "file or directory not found"],
  [/^EACCES\b/, "permission denied"],
  [/^EPERM\b/, "operation not permitted"],
  [/^ENOTDIR\b/, "path is not a directory"],
  [/^EISDIR\b/, "path is a directory"],
  [/^EEXIST\b/, "file already exists"]
];
function userFacingError(error, maxLength = USER_ERROR_MAX_LENGTH) {
  const raw = errorMessage(error);
  const plain = raw.split(`
`).filter((line) => !STACK_FRAME.test(line)).join(" ").replace(ERROR_PREFIX, "").replace(/\s+/g, " ").trim();
  const friendly = SYSTEM_PHRASES.find(([pattern]) => pattern.test(plain))?.[1] ?? plain;
  if (!friendly || NULLISH.has(friendly))
    return "an unexpected error occurred";
  const width = Number.isFinite(maxLength) && maxLength > 1 ? Math.floor(maxLength) : USER_ERROR_MAX_LENGTH;
  return friendly.length > width ? `${friendly.slice(0, safeCutIndex(friendly, width - 1))}\u2026` : friendly;
}
// src/tui/app-helpers.ts
var createTimerBookkeeping = () => {
  const intentTimers = new Map;
  const disposers = [];
  const cancelIntentTimer = (sessionID) => {
    const pending = intentTimers.get(sessionID);
    if (pending !== undefined)
      clearTimeout(pending);
    intentTimers.delete(sessionID);
  };
  return {
    noteIntent: (sessionID, ms, onExpire) => {
      cancelIntentTimer(sessionID);
      intentTimers.set(sessionID, setTimeout(() => {
        intentTimers.delete(sessionID);
        onExpire();
      }, ms));
    },
    clearIntent: cancelIntentTimer,
    trackDisposers: (...next) => {
      disposers.push(...next);
    },
    dispose: () => {
      for (const dispose of disposers)
        dispose();
      for (const pending of intentTimers.values())
        clearTimeout(pending);
      intentTimers.clear();
    }
  };
};
var uiFileSink = () => {
  const file = process.env.GOAL_LOOP_LOG_FILE;
  if (file === undefined || file.trim() === "")
    return;
  const quiet = {
    info: () => {},
    warn: (message, extra) => console.warn(`goal-loop: ${message}`, extra),
    error: () => {}
  };
  return withFileSink(quiet, file);
};
var logUiError = (where, error) => {
  try {
    console.error(`goal-loop: ${where}`, error);
  } catch {}
  try {
    uiFileSink()?.error(where, { error: errorSignature(error) });
  } catch {}
};
var createToaster = (deps) => {
  const safeToast = (options) => {
    try {
      deps.showToast({ ...options, variant: options.variant ?? "info" });
    } catch {}
  };
  const toastError = (title, error, sessionID, detail) => {
    logUiError(title, error);
    safeToast({
      title,
      message: detail ? `${detail}: ${userFacingError(error)}` : userFacingError(error),
      variant: "error",
      duration: TOAST_ERROR_MS,
      sessionID
    });
  };
  return { safeToast, toastError };
};
var createWorkLoopPoller = (deps) => {
  let lastWorkPollError;
  return async () => {
    try {
      const result = await deps.readWork();
      if (result === undefined)
        return;
      if (!deps.isCurrent())
        return;
      lastWorkPollError = undefined;
      deps.applyResult(result);
      deps.markTick();
    } catch (error) {
      const signature = errorSignature(error);
      if (signature !== lastWorkPollError) {
        lastWorkPollError = signature;
        logUiError("work-loop poll failed", error);
      }
    }
  };
};

// src/tui/mount.tsx
import { memo as _$memo, createElement as _$createElement, setProp as _$setProp, createComponent as _$createComponent, insert as _$insert, insertNode as _$insertNode, createTextNode as _$createTextNode, effect as _$effect } from "@opentui/solid";
import { createSignal, Show, ErrorBoundary } from "solid-js";

// src/runtime/rpc.ts
import { Rpc } from "@opencode/plugin/rpc";
var sessionInput = {
  type: "object",
  properties: { sessionID: { type: "string" } },
  required: ["sessionID"],
  additionalProperties: false
};
var GoalRpc = Rpc.define({
  id: "goal",
  methods: {
    work: {
      input: sessionInput,
      output: {
        type: "object",
        properties: {
          work: {
            anyOf: [
              {
                type: "object",
                properties: {
                  armed: { type: "boolean" },
                  idleSinceMs: { type: "number" },
                  armedAtMs: { type: "number" },
                  reportSeen: { type: "boolean" },
                  blockedUntilMs: { type: "number" },
                  blocker: { type: "string" }
                },
                required: ["armed", "reportSeen"]
              },
              { type: "null" }
            ]
          }
        },
        required: ["work"]
      }
    },
    stop: {
      input: sessionInput,
      output: {
        type: "object",
        properties: { stopped: { type: "boolean" } },
        required: ["stopped"]
      }
    },
    newTab: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" }, prompt: { type: "string" } },
        required: ["sessionID", "prompt"],
        additionalProperties: false
      },
      output: {
        type: "object",
        properties: {
          tabID: { anyOf: [{ type: "string" }, { type: "null" }] },
          title: { type: "string" }
        },
        required: ["tabID", "title"]
      }
    }
  },
  events: {
    notice: {
      schema: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          kind: { type: "string" },
          level: { type: "string", enum: ["info", "success", "warning", "error"] },
          title: { type: "string" },
          message: { type: "string" }
        },
        required: ["sessionID", "kind", "level", "title", "message"]
      }
    },
    tab: {
      schema: {
        type: "object",
        properties: { sessionID: { type: "string" } },
        required: ["sessionID"]
      }
    }
  }
});

// src/core/ui/hud.ts
var WORK_IDLE_TARGET_MS = 60000;
var idleClock = (ms) => {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, "0")}`;
};
var WORK_ELAPSED_UNITS = [
  ["y", 31536000],
  ["mo", 2592000],
  ["wk", 604800],
  ["d", 86400],
  ["h", 3600],
  ["m", 60],
  ["s", 1]
];
var workElapsedText = (ms) => {
  const totalSeconds = Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 1000)) : 0;
  if (totalSeconds === 0)
    return "0s";
  const parts = [];
  let rest = totalSeconds;
  for (const [suffix, size] of WORK_ELAPSED_UNITS) {
    const value = Math.floor(rest / size);
    if (value > 0) {
      parts.push([value, suffix]);
      rest -= value * size;
    }
  }
  return parts.slice(0, 3).map(([value, suffix], index) => `${index === 0 ? value : String(value).padStart(2, "0")}${suffix}`).join(" ");
};
var workIdleText = (work, nowMs, includeUptime = true) => {
  if (!work?.armed)
    return "";
  const uptime = includeUptime && work.armedAtMs !== undefined && Number.isFinite(work.armedAtMs) ? ` \xB7 up ${workElapsedText(nowMs - work.armedAtMs)}` : "";
  if (work.idleSinceMs === undefined || (work.blockedUntilMs ?? 0) > nowMs)
    return `work${uptime}`;
  const elapsed = idleClock(nowMs - work.idleSinceMs);
  return `work idle ${elapsed} / ${idleClock(WORK_IDLE_TARGET_MS)} \xB7 ${work.reportSeen ? "work" : "retry"}${uptime}`;
};
var motionDisabled = (env) => env.NO_COLOR !== undefined || env.TERM === "dumb";

// src/tui/mount.tsx
var createHudView = (deps) => {
  const {
    context,
    activity
  } = deps;
  const reducedColor = motionDisabled(process.env);
  const [workBySession, setWorkBySession] = createSignal({});
  const [workNow, setWorkNow] = createSignal(Date.now());
  const workSessionOf = new Map;
  const workPolls = new Map;
  let workTimer;
  let workDisposed = false;
  const pollWorkSession = (sessionID) => {
    let poll = workPolls.get(sessionID);
    if (!poll) {
      poll = createWorkLoopPoller({
        readWork: async () => {
          const client = context.client;
          const rpc = client?.rpc?.(GoalRpc);
          if (!rpc)
            return;
          let at;
          try {
            const location = context.data?.session?.get?.(sessionID)?.location ?? context.location;
            if (location)
              at = {
                location
              };
          } catch {}
          return await rpc.work({
            sessionID
          }, at);
        },
        isCurrent: () => !workDisposed,
        applyResult: (result) => {
          if (result.work === null)
            setWorkBySession((previous) => ({
              ...previous,
              [sessionID]: null
            }));
          else if (result.work) {
            const work = result.work;
            setWorkBySession((previous) => ({
              ...previous,
              [sessionID]: work
            }));
          }
        },
        markTick: () => setWorkNow(Date.now())
      });
      workPolls.set(sessionID, poll);
    }
    return poll();
  };
  const tickWorkSessions = () => {
    const sessionIDs = new Set;
    for (const sessionOf of workSessionOf.values()) {
      try {
        const sessionID = sessionOf();
        if (sessionID)
          sessionIDs.add(sessionID);
      } catch {}
    }
    for (const sessionID of sessionIDs)
      pollWorkSession(sessionID);
  };
  const registerWorkSession = (props, sessionOf) => {
    if (workDisposed)
      return;
    workSessionOf.set(props, sessionOf);
    if (workTimer === undefined) {
      workTimer = setInterval(tickWorkSessions, 1000);
      workTimer.unref?.();
    }
    try {
      const sessionID = sessionOf();
      if (sessionID)
        pollWorkSession(sessionID);
    } catch {}
  };
  const disposeWorkPoll = () => {
    workDisposed = true;
    if (workTimer !== undefined)
      clearInterval(workTimer);
    workTimer = undefined;
    workSessionOf.clear();
    workPolls.clear();
  };
  const render = (props) => {
    registerWorkSession(props, () => props.sessionID);
    const intent = () => intentForActivity(activity()[props.sessionID]);
    const workText = () => {
      const work = workBySession()[props.sessionID] ?? null;
      if (!work)
        return "";
      const live = activity()[props.sessionID];
      const executing = live !== undefined && (Object.keys(live.calls).length > 0 || live.notice === "thinking" || live.notice === "waiting");
      return workIdleText(executing ? {
        ...work,
        idleSinceMs: undefined
      } : work, workNow());
    };
    const sandbox = () => deps.sandboxFor?.(props.sessionID);
    const sandboxColor = (chip) => chip.warning && !reducedColor ? context.theme.text.feedback.warning.base : context.theme.text.muted;
    const accent = (value) => {
      if (reducedColor)
        return context.theme.text.muted;
      switch (intentAccent(value)) {
        case "info":
          return context.theme.text.feedback.info.base;
        case "warning":
          return context.theme.text.feedback.warning.base;
        case "success":
          return context.theme.text.feedback.success?.base ?? context.theme.text.feedback.info.base;
        case "error":
          return context.theme.text.feedback.error?.base ?? context.theme.text.feedback.warning.base;
        default:
          return context.theme.text.muted;
      }
    };
    return _$createComponent(ErrorBoundary, {
      fallback: () => _$createElement("box"),
      get children() {
        return _$createComponent(Show, {
          get when() {
            return intent() !== undefined || workText() !== "" || sandbox() !== undefined;
          },
          get children() {
            var _el$ = _$createElement("box");
            _$setProp(_el$, "position", "absolute");
            _$setProp(_el$, "top", -1);
            _$setProp(_el$, "left", 0);
            _$setProp(_el$, "height", 1);
            _$setProp(_el$, "flexDirection", "row");
            _$insert(_el$, _$createComponent(Show, {
              get when() {
                return intent();
              },
              children: (value) => (() => {
                var _el$3 = _$createElement("text"), _el$4 = _$createTextNode(` `);
                _$insertNode(_el$3, _el$4);
                _$setProp(_el$3, "wrapMode", "none");
                _$setProp(_el$3, "flexShrink", 0);
                _$insert(_el$3, () => intentGlyph(value(), reducedColor), _el$4);
                _$insert(_el$3, () => intentWord(value()), null);
                _$effect((_$p) => _$setProp(_el$3, "fg", accent(value()), _$p));
                return _el$3;
              })()
            }), null);
            _$insert(_el$, _$createComponent(Show, {
              get when() {
                return workText();
              },
              children: (text) => (() => {
                var _el$5 = _$createElement("text");
                _$setProp(_el$5, "wrapMode", "none");
                _$setProp(_el$5, "flexShrink", 0);
                _$insert(_el$5, () => intent() ? " \xB7 " : "", null);
                _$insert(_el$5, text, null);
                _$effect((_$p) => _$setProp(_el$5, "fg", intent() ? context.theme.text.faint : context.theme.text.muted, _$p));
                return _el$5;
              })()
            }), null);
            _$insert(_el$, _$createComponent(Show, {
              get when() {
                return sandbox();
              },
              children: (chip) => (() => {
                var _el$6 = _$createElement("text");
                _$setProp(_el$6, "wrapMode", "none");
                _$setProp(_el$6, "flexShrink", 0);
                _$insert(_el$6, () => intent() !== undefined || workText() !== "" ? " \xB7 " : "", null);
                _$insert(_el$6, () => chip().text, null);
                _$effect((_$p) => _$setProp(_el$6, "fg", sandboxColor(chip()), _$p));
                return _el$6;
              })()
            }), null);
            return _el$;
          }
        });
      }
    });
  };
  context.ui.slot({
    append: "session.composer.top",
    render
  });
  return {
    render,
    dispose: disposeWorkPoll
  };
};

// src/tui/notices.ts
var ATTENTION_KINDS = new Set(["failed", "error"]);
var createNotices = (deps) => {
  const onNotice = (notice) => {
    try {
      onNoticeInner(notice);
    } catch (error) {
      logUiError("notice handler failed", error);
      deps.safeToast({ title: "goal-loop notice handler failed", message: "see logs", variant: "error", duration: TOAST_WARNING_MS });
    }
  };
  const onNoticeInner = (notice) => {
    const here = deps.currentSession() === notice.sessionID;
    const important = ATTENTION_KINDS.has(notice.kind) || notice.level === "error";
    if (!here && !important)
      return;
    deps.safeToast({
      title: notice.title,
      message: notice.message,
      variant: notice.level,
      sessionID: notice.sessionID,
      duration: notice.level === "error" || notice.level === "warning" ? TOAST_WARNING_MS : TOAST_NOTICE_MS
    });
    if (!important)
      return;
    try {
      deps.notify({
        title: `OpenCode \xB7 ${notice.title}`,
        message: notice.message,
        notification: { when: "blurred" },
        sound: { name: notice.level === "success" ? "done" : "error", when: "blurred" }
      }).catch((error) => logUiError("notice attention notify failed", error));
    } catch (error) {
      logUiError("notice attention notify failed", error);
    }
  };
  return { onNotice };
};

// src/core/foundation/abort-sleep.ts
var abortableSleep = (ms, signal) => new Promise((resolve) => {
  if (signal.aborted) {
    resolve();
    return;
  }
  const onAbort = () => {
    clearTimeout(timer);
    resolve();
  };
  const timer = setTimeout(() => {
    signal.removeEventListener("abort", onAbort);
    resolve();
  }, Math.min(ms, 2147483647));
  signal.addEventListener("abort", onAbort, { once: true });
});

// src/core/ui/rpc-pump.ts
var RPC_RESUBSCRIBE_DELAY_MS = 1000;
var pumpRpcEvent = async (options) => {
  const { name, signal, subscribe, handle, catchUp, log } = options;
  const sleep = options.sleep ?? abortableSleep;
  while (!signal.aborted) {
    try {
      for await (const event of subscribe()) {
        if (signal.aborted)
          return;
        try {
          handle(event);
        } catch (error) {
          log?.("rpc event handler failed", { name, error: errorMessage(error) });
        }
      }
      log?.("rpc event stream ended", { name });
    } catch (error) {
      log?.("rpc event stream dropped", { name, error: errorMessage(error) });
    }
    if (signal.aborted)
      return;
    try {
      catchUp?.();
    } catch (error) {
      log?.("rpc catch-up failed", { name, error: errorMessage(error) });
    }
    await sleep(RPC_RESUBSCRIBE_DELAY_MS, signal);
  }
};

// src/core/foundation/types.ts
var LIVE_STATUSES = new Set(["active", "paused"]);
var VERIFY_CHECK_TYPES = new Set([
  "typecheck",
  "tests",
  "lint",
  "build",
  "smoke",
  "custom",
  "goal-declared"
]);
var VERIFY_EVIDENCE_MODES = new Set(["command", "artifact", "either"]);
var VERIFY_CHECK_SOURCES = new Set(["configured", "legacy", "goal-declared"]);
var VERIFY_RUN_STATES = new Set(["executed", "artifact", "reused", "skipped"]);
var TERMINAL_RECORD_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

// src/core/foundation/host-platform.ts
var OS_FAMILY = {
  linux: "linux",
  darwin: "macos",
  win32: "windows"
};
function hostOsFamily(platform = process.platform) {
  return OS_FAMILY[platform] ?? "other";
}
function isWindowsHost(platform = process.platform) {
  return hostOsFamily(platform) === "windows";
}

// src/core/coordinator/wire.ts
var isWindowsDrivePathOnPosix = (path, platform) => !isWindowsHost(platform) && /^[A-Za-z]:[\\/]/.test(path);
var isString = (value) => typeof value === "string";
var GOAL_STATUSES = new Set(["active", "paused", "achieved", "impossible", "cleared", "failed"]);
var PAUSE_CAUSES = new Set(["cap", "stall", "user", "repeated_failure", "usage_limit"]);
var VERDICTS = new Set(["met", "not_met", "impossible"]);
var NOTICE_KINDS = new Set([
  "set",
  "status",
  "cleared",
  "achieved",
  "impossible",
  "paused",
  "resumed",
  "retry",
  "failed",
  "checkin",
  "error",
  "compact",
  "loop"
]);
var isNoticeKind = (value) => isString(value) && NOTICE_KINDS.has(value);
var NOTICE_LEVELS = new Set(["info", "success", "warning", "error"]);
var isNoticeLevel = (value) => isString(value) && NOTICE_LEVELS.has(value);
var VERIFY_EXECUTION_MODES = new Set(["command", "artifact", "reused-command", "reused-artifact", "skipped"]);
var PENDING_EVALUATION_PHASES = new Set(["evaluate", "continue"]);
var parseNotice = (value) => {
  if (!isRecord(value))
    return;
  const { sessionID, kind, level, title, message } = value;
  if (!isString(sessionID) || sessionID === "")
    return;
  if (!isNoticeKind(kind) || !isNoticeLevel(level))
    return;
  if (!isString(title) || !isString(message))
    return;
  return { sessionID, kind, level, title, message };
};

// src/tui/rpc-pump-setup.ts
var createRpcPump = (deps) => {
  const controller = new AbortController;
  const PUMP_GENERATION_KEY = "__opencodeGoalTuiRpcPump__";
  const generation = globalThis[PUMP_GENERATION_KEY];
  if (generation instanceof AbortController)
    generation.abort();
  globalThis[PUMP_GENERATION_KEY] = controller;
  const dropLogged = new Set;
  const parsedOrDropped = (name, parsed, event) => {
    if (parsed === undefined && !dropLogged.has(name)) {
      dropLogged.add(name);
      logUiError(`${name} event dropped (unparsable)`, event);
    }
    return parsed;
  };
  const handleNoticeEvent = (event) => {
    try {
      const notice = parsedOrDropped("notice", parseNotice(event?.data), event);
      if (notice)
        deps.onNotice(notice);
    } catch (error) {
      logUiError("notice event handler failed", error);
    }
  };
  const handleTabEvent = (event) => {
    try {
      const sessionID = event?.data?.sessionID;
      if (typeof sessionID === "string" && sessionID)
        deps.onTab(sessionID);
      else
        parsedOrDropped("tab", undefined, event);
    } catch (error) {
      logUiError("tab event handler failed", error);
    }
  };
  const pumpLog = (event, detail) => logUiError(event, detail);
  pumpRpcEvent({
    name: "notice",
    signal: controller.signal,
    subscribe: () => deps.subscribe("notice", controller.signal),
    handle: handleNoticeEvent,
    sleep: abortableSleep,
    log: pumpLog
  });
  pumpRpcEvent({
    name: "tab",
    signal: controller.signal,
    subscribe: () => deps.subscribe("tab", controller.signal),
    handle: handleTabEvent,
    sleep: abortableSleep,
    log: pumpLog
  });
  return { abort: () => controller.abort() };
};

// src/core/parse/work.ts
function parseWorkTrigger(text) {
  const normalized = text.trim().toLowerCase();
  if (normalized === "work")
    return "start";
  if (normalized === "stop")
    return "stop";
  return;
}
// src/core/parse/tab-directive.ts
var TAB_TITLE_MAX_CHARS = 60;
var TAB_DIRECTIVE_PREFIX = /^\s*@tab(?=$|[\s:])/i;
function deriveTabTitle(prompt) {
  const firstLine = prompt.split(`
`)[0] ?? "";
  const collapsed = firstLine.replace(/\s+/g, " ").trim();
  if (collapsed.length <= TAB_TITLE_MAX_CHARS)
    return collapsed;
  return `${collapsed.slice(0, TAB_TITLE_MAX_CHARS - 1).trimEnd()}\u2026`;
}
function parseTabDirective(text) {
  const match = TAB_DIRECTIVE_PREFIX.exec(text);
  if (!match)
    return;
  const prompt = text.slice(match[0].length).replace(/^\s*:\s*/, "").trim();
  if (prompt === "")
    return "empty";
  return { prompt, title: deriveTabTitle(prompt) };
}
// src/core/parse/sponsored-payload.ts
var CONFUSABLES = new Map(Object.entries({
  "\u043E": "o",
  "\u0435": "e",
  "\u0430": "a",
  "\u0440": "p",
  "\u0441": "c",
  "\u0443": "y",
  "\u0445": "x",
  "\u0456": "i",
  "\u0458": "j",
  "\u0455": "s",
  "\u0501": "d",
  "\u0261": "g",
  "\u0578": "n",
  "\u043C": "m",
  "\u0442": "t",
  "\u043A": "k",
  "\u0432": "b",
  "\u043D": "h",
  "\u03B1": "a",
  "\u03BF": "o",
  "\u03C1": "p",
  "\u03B5": "e",
  "\u03B9": "i",
  "\u03BA": "k",
  "\u03BD": "v",
  "\u03C4": "t",
  "\u03C5": "u",
  "\u03C7": "x"
}));
// src/tui/work-stop.ts
var WORK_STOP_COMMAND_ID = "input.submit";
var PROMPT_CLEAR_COMMAND_ID = "prompt.clear";
var createWorkStopCommand = (deps) => {
  let tabStartInFlight = false;
  const runTabDirective = (sessionID, prompt) => {
    tabStartInFlight = true;
    deps.startTab(sessionID, prompt).then((result) => {
      tabStartInFlight = false;
      if (!result.tabID) {
        deps.toastError("Could not start a live tab", new Error("the server did not create a tab"), sessionID);
        return;
      }
      deps.clearPrompt();
      deps.toast({
        title: "Live tab",
        message: `Started "${result.title}" in the background \u2014 you stayed in this session.`,
        variant: "success",
        sessionID
      });
    }, (error) => {
      tabStartInFlight = false;
      deps.toastError("Could not start a live tab", error, sessionID);
    });
  };
  return {
    id: WORK_STOP_COMMAND_ID,
    bind: false,
    run: () => {
      const sessionID = deps.sessionID();
      if (!sessionID)
        return false;
      const editor = deps.focusedEditor();
      if (!editor || editor.traits?.role !== "prompt" && (editor.id !== "" || editor.traits?.role !== undefined))
        return false;
      if (editor.traits?.status === "SHELL")
        return false;
      if (parseWorkTrigger(editor.plainText) === "stop") {
        deps.clearPrompt();
        deps.stopWork(sessionID).then((result) => deps.toast({
          title: "Work loop",
          message: result.stopped ? "Stopped. No further wakes." : "Not running.",
          variant: result.stopped ? "success" : "info",
          sessionID
        }), (error) => deps.toastError("Could not stop the work loop", error, sessionID));
        return;
      }
      const tab = parseTabDirective(editor.plainText);
      if (tab === undefined || !deps.startTab)
        return false;
      if (tab === "empty") {
        deps.toast({ title: "Live tab", message: "Usage: @tab <task> \u2014 the task runs in a new live tab.", variant: "info", sessionID });
        return;
      }
      if (tabStartInFlight)
        return;
      runTabDirective(sessionID, tab.prompt);
      return;
    }
  };
};

// src/runtime/run-state.ts
import { homedir } from "os";
import { isAbsolute, join } from "path";

// src/core/foundation/presence.ts
import { lstatSync } from "fs";
function provesAbsence(error) {
  const code = error?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}
function pathPresence(path) {
  try {
    lstatSync(path);
    return "present";
  } catch (error) {
    return provesAbsence(error) ? "absent" : "unknown";
  }
}
function presentOrUnknown(path) {
  return pathPresence(path) !== "absent";
}

// src/runtime/run-state.ts
function homeDirectory(env) {
  const fromEnv = env.HOME?.trim();
  return fromEnv ? fromEnv : homedir();
}
function runStatePaths(env, projectRoot, home = homeDirectory(env)) {
  const xdg = env.XDG_CONFIG_HOME;
  const configHome = xdg && isAbsolute(xdg) ? xdg : join(home, ".config");
  return { global: join(configHome, "goal-loop", "stopped"), project: join(projectRoot, ".goal-loop", "stopped") };
}
function readRunState(env, projectRoot, home) {
  const paths = runStatePaths(env, projectRoot, home);
  const markers = [];
  if (presentOrUnknown(paths.global))
    markers.push("global");
  if (presentOrUnknown(paths.project))
    markers.push("project");
  return { stopped: markers.length > 0, markers, paths };
}

// src/core/coordinator/git.ts
import { readFileSync, statSync as statSync2 } from "fs";
import { basename, dirname as dirname2, isAbsolute as isAbsolute2, join as join2, resolve } from "path";
function findRepository(start) {
  let dir = resolve(start);
  for (;; ) {
    const found = repositoryAt(dir);
    if (found)
      return found;
    const parent = dirname2(dir);
    if (parent === dir)
      return;
    dir = parent;
  }
}
function resolveProjectRoot(directory) {
  if (isWindowsDrivePathOnPosix(directory))
    return directory;
  return findRepository(directory)?.root ?? resolve(directory);
}
function repositoryAt(dir) {
  const marker = join2(dir, ".git");
  if (!presentOrUnknown(marker))
    return;
  try {
    if (statSync2(marker).isDirectory())
      return { root: dir, gitDir: marker };
    const pointer = readFileSync(marker, "utf8");
    const match = /^gitdir:\s*(.+)$/m.exec(pointer);
    const target = match?.[1]?.trim();
    if (!target)
      return { root: dir, gitDir: marker };
    const gitDir = isAbsolute2(target) ? target : resolve(dir, target);
    return presentOrUnknown(gitDir) ? { root: dir, gitDir } : undefined;
  } catch {
    return { root: dir, gitDir: marker };
  }
}

// src/core/foundation/sandbox.ts
import { basename as basename2, resolve as resolve2 } from "path";
var SANDBOX_METADATA_KEY = "goal.sandbox";
var SANDBOX_DEFAULTS = {
  mode: "off",
  roots: [],
  untrustedProviders: [],
  untrustedModels: []
};
var MODES = new Set(["off", "repo", "allowlist"]);
var readMode = (value) => typeof value === "string" && MODES.has(value) ? value : undefined;
var readStrings = (value) => (isArray(value) ? value : [value]).filter((item) => typeof item === "string").map((item) => item.trim()).filter((item) => item !== "");
function resolveSandboxPolicy(value, report) {
  if (value == null)
    return SANDBOX_DEFAULTS;
  if (typeof value === "string") {
    const mode = readMode(value.trim());
    if (mode !== undefined)
      return { ...SANDBOX_DEFAULTS, mode };
    report("sandbox", '"off", "repo", "allowlist" or an object');
    return SANDBOX_DEFAULTS;
  }
  if (!isRecord(value)) {
    report("sandbox", '"off", "repo", "allowlist" or an object');
    return SANDBOX_DEFAULTS;
  }
  const mode = readMode(value.mode);
  if (value.mode !== undefined && typeof value.mode === "string" && value.mode.trim() !== "" && mode === undefined)
    report("sandbox.mode", '"off", "repo" or "allowlist"');
  for (const field of ["roots", "untrustedProviders", "untrustedModels"]) {
    const raw = value[field];
    if (raw !== undefined && readStrings(raw).length === 0)
      report(`sandbox.${field}`, "non-empty strings");
  }
  return {
    mode: mode ?? "off",
    roots: readStrings(value.roots),
    untrustedProviders: readStrings(value.untrustedProviders),
    untrustedModels: readStrings(value.untrustedModels)
  };
}
function isUntrustedModel(policy, model) {
  if (!model)
    return false;
  if (policy.untrustedProviders.includes(model.providerID))
    return true;
  return policy.untrustedModels.includes(`${model.providerID}/${model.id}`);
}
function sandboxOverride(metadata) {
  if (!isRecord(metadata))
    return;
  const raw = metadata[SANDBOX_METADATA_KEY];
  if (!isRecord(raw))
    return;
  const mode = readMode(raw.mode);
  const roots = raw.roots === undefined ? undefined : readStrings(raw.roots);
  if (mode === undefined && roots === undefined)
    return;
  return { ...mode !== undefined ? { mode } : {}, ...roots !== undefined ? { roots } : {} };
}
var resolveRoots = (roots, sessionRoot) => (roots.length > 0 ? roots : ["."]).map((root) => resolve2(sessionRoot, root));
function effectiveSandbox(policy, session) {
  const override = sandboxOverride(session.metadata);
  const untrusted = isUntrustedModel(policy, session.model);
  const mode = override?.mode ?? (policy.mode !== "off" ? policy.mode : untrusted ? "repo" : "off");
  if (mode === "off")
    return { mode, roots: [] };
  if (mode === "repo")
    return { mode, roots: [session.root] };
  return { mode, roots: resolveRoots(override?.roots ?? policy.roots, session.root) };
}
var SHELL_TOOLS = new Set(["bash", "shell"]);
var SHELL_DEVICES = new Set(["/dev/null", "/dev/stdout", "/dev/stderr", "/dev/stdin"]);
function sandboxChip(state, untrusted) {
  if (state.mode === "repo")
    return { text: "sandbox repo", warning: false };
  if (state.mode === "allowlist") {
    const root = state.roots[0];
    const label = state.roots.length === 1 && root !== undefined ? basename2(root) : `${state.roots.length} roots`;
    return { text: `sandbox ${label}`, warning: false };
  }
  return untrusted ? { text: "sandbox unlocked", warning: true } : undefined;
}

// src/tui/app.tsx
var app_default = Plugin.define({
  id: "goal-loop.tui",
  setup(context) {
    if (readRunState(process.env, resolveProjectRoot(context.location?.directory ?? process.cwd())).stopped)
      return;
    const timers = createTimerBookkeeping();
    const rpc = context.client.rpc(GoalRpc);
    const [activity, setActivity] = createSignal2({});
    const sandboxPolicy = resolveSandboxPolicy(context.options?.sandbox, () => {});
    const [sandboxRevision, setSandboxRevision] = createSignal2(0);
    const bumpSandbox = () => setSandboxRevision((revision) => revision + 1);
    const sandboxFor = (sessionID) => {
      sandboxRevision();
      const info = context.data.session.get(sessionID);
      const root = resolveProjectRoot(info?.location?.directory ?? context.location?.directory ?? process.cwd());
      const state = effectiveSandbox(sandboxPolicy, {
        root,
        model: info?.model,
        metadata: info?.metadata
      });
      return sandboxChip(state, isUntrustedModel(sandboxPolicy, info?.model));
    };
    const noteSignal = (signal) => {
      const sid = signal.sessionID;
      if (!sid)
        return;
      setActivity((previous) => applyIntentSignal(previous, signal));
      if (signal.type === "execution-interrupted")
        timers.clearIntent(sid);
      if (!NOTICE_SIGNALS.has(signal.type))
        return;
      timers.noteIntent(sid, INTENT_TTL_MS, () => setActivity((previous) => fadeNotice(previous, sid)));
    };
    timers.trackDisposers(context.data.on("session.tool.input.started", (event) => noteSignal({
      type: "tool-input",
      sessionID: event.data.sessionID,
      callID: event.data.id,
      name: event.data.name
    })), context.data.on("session.tool.progress", (event) => noteSignal({
      type: "tool-progress",
      sessionID: event.data.sessionID,
      callID: event.data.id
    })), context.data.on("session.tool.success", (event) => noteSignal({
      type: "tool-success",
      sessionID: event.data.sessionID,
      callID: event.data.id
    })), context.data.on("session.tool.failed", (event) => noteSignal({
      type: "tool-failed",
      sessionID: event.data.sessionID,
      callID: event.data.id
    })), context.data.on("permission.asked", (event) => noteSignal({
      type: "permission-asked",
      sessionID: event.data.sessionID
    })), context.data.on("permission.replied", (event) => noteSignal({
      type: "permission-replied",
      sessionID: event.data.sessionID
    })), context.data.on("session.execution.started", (event) => noteSignal({
      type: "execution-started",
      sessionID: event.data.sessionID
    })), context.data.on("session.execution.succeeded", (event) => noteSignal({
      type: "execution-succeeded",
      sessionID: event.data.sessionID
    })), context.data.on("session.execution.failed", (event) => noteSignal({
      type: "execution-failed",
      sessionID: event.data.sessionID
    })), context.data.on("session.execution.interrupted", (event) => noteSignal({
      type: "execution-interrupted",
      sessionID: event.data.sessionID
    })), context.data.on("session.metadata.updated", bumpSandbox), context.data.on("session.model.selected", bumpSandbox));
    const currentSession = () => {
      try {
        const route = context.ui.router.current();
        return route.type === "session" ? route.sessionID : undefined;
      } catch {
        return;
      }
    };
    const {
      safeToast,
      toastError
    } = createToaster({
      showToast: (options) => context.ui.toast.show(options)
    });
    const rpcAt = (sessionID) => {
      try {
        const location = context.data?.session?.get?.(sessionID)?.location ?? context.location;
        return location ? {
          location
        } : undefined;
      } catch {
        return;
      }
    };
    context.keymap.layer(() => ({
      priority: 1,
      commands: [createWorkStopCommand({
        sessionID: currentSession,
        focusedEditor: () => context.renderer.currentFocusedEditor,
        clearPrompt: () => context.keymap.dispatch(PROMPT_CLEAR_COMMAND_ID),
        stopWork: async (sessionID) => {
          return await rpc.stop({
            sessionID
          }, rpcAt(sessionID));
        },
        startTab: async (sessionID, prompt) => await rpc.newTab({
          sessionID,
          prompt
        }, rpcAt(sessionID)),
        toast: safeToast,
        toastError
      })]
    }));
    const notices = createNotices({
      currentSession,
      safeToast,
      notify: (input) => context.attention.notify(input)
    });
    const hud = createHudView({
      context,
      activity,
      sandboxFor
    });
    const rpcPump = createRpcPump({
      subscribe: (name, signal) => rpc.events.subscribe(name, {
        signal
      }),
      onNotice: notices.onNotice,
      onTab: (sessionID) => {
        try {
          context.ui.tabs.open(sessionID);
        } catch (error) {
          logUiError("open tab failed", error);
        }
      }
    });
    return () => {
      timers.dispose();
      hud.dispose();
      rpcPump.abort();
    };
  }
});
export {
  AGENT_ICONS,
  INTENT_TTL_MS,
  NOTICE_SIGNALS,
  NO_ACTIVITY,
  activityBadgeCells,
  applyIntentSignal,
  app_default as default,
  fadeNotice,
  intentAccent,
  intentForActivity,
  intentGlyph,
  intentWord,
  pruneActivityMapToKnownSessions,
  resolveToolIntent,
  withIntentGlyph
};
