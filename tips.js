// 풀기 전에 보여 주는 짧은 알림. 말과, 그 말이 도움이 되는 문제의 id만 둔다(문제 내용은 적지 않는다).
// 한 분량에 여러 가지가 있으면 오래 안 본 것을, 같으면 위에 있는 것을 먼저 보인다. 언제 보일지는 app.js의 pickTip이 정한다.
const Tips = (() => {
  const KINDS = {
    area: { title: '겉넓이 문제가 있어요', say: ['전개도가 없으면 먼저 그리고, 면마다 넓이를 적어 봐요.', '여섯 면을 다 셌는지 세어 본 뒤에 더해요.'],
      ids: 'top61-137-1 top61-137-2 top61-137-3 top61-137-4 top61-137-5 top61-137-6 top61-142-1-1 top61-142-1-2 top61-142-1-3 top61-143-2-1 top61-143-2-2 top61-147-6-1 top61-147-6-2 top61-151-1' },
    ratio: { title: '비율 문제가 있어요', say: ['"~에 대한"이 붙은 말을 먼저 찾아봐요. 그것이 기준량이에요.', '기준량에 밑줄을 긋고 시작해요.'],
      ids: 'ssen-484 top61-87-1 top61-87-2 top61-87-3 top61-87-4 top61-87-5 top61-87-6 top61-89-1 top61-89-4 top61-91-1 top61-91-6 top61-92-1-1 top61-92-1-2 top61-92-1-3 top61-93-2-2 top61-97-6-1 top61-97-6-2 top61-97-6-3 top61-99-1 top61-99-3 top61-101-8 top61-101-9 top61-102-12 top61-105-4 top61-106-7 top61-106-9' },
    unit: { title: '단위를 맞춰야 하는 문제가 있어요', say: ['식을 쓰기 전에 단위를 하나로 맞춰요.', '36분은 36/60시간, 500cm는 5m처럼 문제 옆에 먼저 적어 두면 편해요.'],
      ids: 'c43-9 c51-10 c54-14 c115-19 s11-18 s20-10 ssen-32 ssen-86 ssen-88 ssen-117 ssen-140 ssen-151 ssen-234 ssen-236 ssen-242 ssen-245 ssen-434 ssen-437 ssen-466 ssen-472 ssen-476 ssen-480 ssen-485 ssen-519 ssen-520 ssen-599 top61-13-3 top61-20-7-1 top61-20-7-2 top61-25-7 top61-28-2 top61-61-6 top61-63-6 top61-71-6-1 top61-71-6-2 top61-72-7-1 top61-72-7-3 top61-77-10 top61-78-14 top61-78-15 top61-80-4 top61-80-5 top61-89-3 top61-103-15 top61-141-2 top61-141-3 top61-141-4 top61-141-5' },
    left: { title: '남은 양을 생각하는 문제가 있어요', say: ['막대를 하나 그리고, 쓴 만큼 칠해 봐요.', '칠하지 않은 곳이 "무엇의 얼마"인지 말해 본 뒤에 식을 써요.'],
      ids: 'c27-17 s11-20 ssen-27 ssen-98 ssen-109 ssen-139 ssen-150 ssen-241 ssen-463 ssen-478 top61-23-2 top61-24-4 top61-27-15 top61-99-2' },
    word: { title: '글로 된 문제가 있어요', say: ['식을 쓰기 전에 "무엇의 얼마"를 구하는지 먼저 말해 봐요.', '구하는 것에 밑줄을 그어 두면 더 쉬워요.'],
      ids: `c14-5 c19-8 c19-10 c25-6 c26-14 c26-15 c39-8 c39-11 c43-8 c47-10 c47-11 c51-8 c51-9 c51-11 c53-6 c53-9 c55-16 c55-19 c55-20 c95-10 c106-6 c106-7 c107-9 c107-10 c110-1 c110-5 c110-6 c110-7 c111-8 c111-10 c111-11 c114-14 c114-15 c115-18
        s6-3 s7-12 s8-19 s9-3 s10-13 s12-1 s12-2 s13-6 s13-7 s13-9 s13-10 s16-4 s16-6 s17-13 s18-19 s19-3 s20-14 s21-17 s21-20 s22-1 s22-2 s22-5 s23-6 s23-7 s23-9 s23-10 s35-8 s35-10 s37-14 s38-15 s38-16 s38-19 s38-20 s40-14 s41-15 s41-16 s41-18 s41-19 s41-20 s42-1 s42-2 s42-3 s42-5 s42-6 s43-7 s43-8 s43-9 s43-10
        ssen-22 ssen-23 ssen-24 ssen-25 ssen-26 ssen-28 ssen-29 ssen-30 ssen-31 ssen-42 ssen-43 ssen-44 ssen-45 ssen-46 ssen-65 ssen-66 ssen-67 ssen-69 ssen-84 ssen-85 ssen-87 ssen-95 ssen-96 ssen-106 ssen-108 ssen-110 ssen-112 ssen-113 ssen-114 ssen-115 ssen-116 ssen-135 ssen-136 ssen-137 ssen-138 ssen-147 ssen-148 ssen-149 ssen-172 ssen-173 ssen-174 ssen-182 ssen-194 ssen-195 ssen-196 ssen-197 ssen-198 ssen-205 ssen-206 ssen-207 ssen-209 ssen-210 ssen-211 ssen-212 ssen-213 ssen-216 ssen-217 ssen-218 ssen-231 ssen-232 ssen-238 ssen-239 ssen-243 ssen-246 ssen-431 ssen-432 ssen-433 ssen-435 ssen-436 ssen-447 ssen-448 ssen-449 ssen-454 ssen-455 ssen-456 ssen-457 ssen-458 ssen-459 ssen-462 ssen-464 ssen-465 ssen-470 ssen-471 ssen-477 ssen-479 ssen-488
        top61-11-2 top61-13-4 top61-13-6 top61-20-7-3 top61-21-8-1 top61-21-8-2 top61-22-9-1 top61-25-8 top61-25-9 top61-29-6 top61-30-9 top61-61-4 top61-63-4 top61-63-5 top61-65-5 top61-70-5-1 top61-70-5-2 top61-71-6-3 top61-72-7-2 top61-73-8-1 top61-74-3 top61-75-6 top61-76-7 top61-76-9 top61-89-2 top61-91-3 top61-91-4 top61-93-2-1 top61-93-2-3 top61-94-3-1 top61-94-3-3 top61-95-4-1 top61-95-4-2 top61-95-4-3 top61-96-5-1 top61-96-5-2 top61-96-5-3 top61-98-7-1 top61-100-4 top61-100-5 top61-100-6 top61-101-7 top61-102-10 top61-103-13 top61-103-14 top61-104-3 top61-105-5 top61-105-6 top61-106-8` }
  };
  for (const k of Object.values(KINDS)) k.ids = new Set(k.ids.trim().split(/\s+/));
  return { KINDS };
})();