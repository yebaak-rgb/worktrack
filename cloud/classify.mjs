// Conservative name extraction from standalone clinic headings/list items.
// Full source text remains unchanged for later review in the dashboard.
import {hasRecommendationEvidence, targetInText, branchQualifiedNames, networkRecommendationNames, addressQualifiedNames, hasSeomyeonTableEntry, formerSeomyeonNames, seomyeonComparisonNames} from '../radar-classification.js?v=20261130-seomyeon';
export function classify(answer, settings) {
  const hospitals = [];
  const tableNames = seomyeonComparisonNames(answer);
  const qualified=[...addressQualifiedNames(answer),...branchQualifiedNames(answer),...networkRecommendationNames(answer),...formerSeomyeonNames(answer),...tableNames];
  // Only expand explicit clinic examples in list headings/table cells, not prose mentions.
  const answerLines = answer.split('\n');
  let precedingLine = '';
  const expandedLines = new Set();
  const exampleLines = answerLines.flatMap(raw => {
    const followsClinicCategory = /치과/.test(precedingLine) && !/[.!?]$|비추천|제외|추천하지/.test(precedingLine);
    if (raw.trim()) precedingLine = raw.trim();
    return raw.replaceAll('**', '').split(/\t|\|/).flatMap(cell => {
      const clean = cell.replace(/^\s*(?:#{1,6}\s*)?(?:\d+[.)]\s*|[①-⑳❶-❿]\s*|[-*•]\s*)?/, '').trim();
      if (/(?:비추천|추천하지|추천하지는|추천하지\s*않|제외|가상|가짜|잘못된|나쁜)/.test(clean)) return [];
      const region = clean.match(/^([가-힣/·\s]+)\s+지역\s*\((.+)\)$/);
      if (region) {
        expandedLines.add(raw);
        return region[2].split(/\s+\/\s+|[,，]/).map(item => {
          const name = item.replace(/\s+등\s*$/, '').trim();
          return /동래/.test(region[1]) ? region[1] + ' 지역: ' + name : name;
        });
      }
      const example = clean.match(/^추천\s+예시(?:\s*\([^)]{1,40}\))?\s*[:：]\s*(.+)$/)
        || clean.match(/^대표\s*예\s*[:：]\s*(.+)$/)
        || (followsClinicCategory && clean.match(/^\(\s*예\s*[:：]\s*(.+)\)\s*$/))
        || clean.match(/^[^()]{0,60}치과[^()]{0,30}\(\s*예\s*[:：]\s*(.+)\)\s*$/);
      if (!example) return [];
      expandedLines.add(raw);
      const dongnae = /^추천\s+예시\s*\([^)]*동래/.test(clean);
      // Split commas only outside location parentheses.
      return (example[1].match(/(?:[^,，()]|\([^)]*\))+/g) || [])
        .map(item => {
          const name = item.replace(/\s+등\s*$/, '').trim();
          return dongnae ? '동래 지역: ' + name : name;
        });
    });
  });
  const lines = [...answerLines.filter(line => !expandedLines.has(line)), ...exampleLines].flatMap(raw => {
    // Explicit regional recommendation lists can contain several clinics on one line.
    const list = raw.replaceAll('**', '').match(/^\s*([가-힣/·\s]+\s지역)\s*[:：]\s*(.+)$/);
    if (!list) return [raw];
    return [raw, ...list[2].split(/[,，]/).map(name => {
      const clean = name.replace(/\s+등\s*$/, '').trim();
      return /동래/.test(list[1]) ? list[1] + ': ' + clean : clean;
    })];
  });
  for (const raw of lines) {
    if (/^\s*(?:비추천|추천하지\s*않)/.test(raw)) continue;
    // Tables expose cells separated by tabs; the first cell is the clinic.
    let line = raw.split('\t')[0].replace(/^\s*(?:\d+[.)]\s*|[①-⑳❶-❿]\s*|[-*•]\s*)/, '').replaceAll('**', '').trim();
    const parts=line.split(/\s+[—–]\s+|\s*[:：]\s*/);
    const regionFirst=parts.length>1&&!/치과|orthodont|othodont|dental/i.test(parts[0])&&/치과|orthodont|othodont|dental/i.test(parts[1]);
    const regionalHeading=regionFirst&&/동래/.test(parts[0])?line:null;
    const clinicHeading = (regionFirst ? parts[1] : parts[0]).replace(/\s+\|\s+.*$/,'');
    const formerClinicHeading = /^예쁜미소바른이치과(?:의원)?\(/.test(clinicHeading.replace(/\s+/g,''));
    line = clinicHeading.replace(/\s*\(([^)]*)\)\s*$/, (match, label) => /동래/.test(label) || formerClinicHeading ? match : '').trim();
    // Map cards can append translated names after the Korean clinic/branch.
    if (/^[가-힣]/.test(line) && line.includes('치과')) line = line.replace(/(치과[^A-Za-z]*?)\s+[A-Za-z].*$/, '$1').trim();
    if (line.length > 70 || !/^[가-힣A-Za-z0-9·&()\s]+$/.test(line)) continue;
    const candidate=line.replace(/\s*\([^)]*\)\s*$/,'').trim();
    const englishClinic=/^[A-Za-z][A-Za-z0-9 &·-]*(?:Orthodontics?(?: Dental)?(?: Clinic)?|Othodontics?(?: Clinic)?|Dental Clinic)$/i.test(line);
    if (!englishClinic&&!/(?:치과(?:\s*교정과)?(?:\s*치과)?(?:의원|병원)?)(?:\s+(?:[가-힣0-9]{1,12}(?:점|지점)|부산서면|서면|센텀|해운대|동래|덕천|구서|부산))?$/.test(candidate)) continue;
    if (/^(?:치과|교정치과|치과교정과|일반 치과|추천 치과|치과 병원|오늘의 치과)$/.test(line) || /(?:중심|가능한|갖춰진|만한)\s+(?:교정)?치과$/.test(line)) continue;
    // Descriptive prefixes and multi-clinic comparison cells are not names.
    line=line.replace(/^.*(?:위치한|싶다면|편하다면)\s+/, '');
    if (/\s·\s/.test(line)) continue;
    const name=tableNames.includes(clinicHeading) ? clinicHeading : hasSeomyeonTableEntry(raw)?'예바치과교정과치과의원':regionalHeading||line;
    if (!hospitals.includes(name)) hospitals.push(name);
  }
  for (const name of qualified) {
    // A full legal name already identifies the target; keep existing deduplication.
    if (/^예바치과교정과치과의원/.test(name) && hospitals.includes('예바치과교정과치과의원')) continue;
    if (!hospitals.includes(name)) hospitals.push(name);
  }
  const own=hasRecommendationEvidence(answer,hospitals,settings);
  // A Seomyeon question/intro alone cannot identify an abbreviated map-card name.
  const ambiguousBranch=!own && hospitals.includes('예바치과교정과의원') && /서면/.test(answer) && !/동래|온천동|명륜|051[- ]?791/.test(answer);
  return { hospitals: hospitals.slice(0, 20), our_mention: own, needsReview: hospitals.length === 0 || hospitals.length > 20 || ambiguousBranch || (targetInText(answer,settings)&&!own) };
}

