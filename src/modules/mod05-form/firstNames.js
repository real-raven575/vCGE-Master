/**
 * MOD05 first-name list (HQ-0427, the Herd's ideas for Glyph): common given names, one clue more that a line is the
 * person's name. Plain words written by hand for this app (no outside list or licence), lower case, no accents
 * (the check folds accents away). A clue, never a rule: a name not on the list is read just as before.
 */
const WORDS = `
aaron abby abigail adam adrian aiden alan albert alex alexa alexander alexis alice alicia alison allison alma amanda
amber amelia amy ana andre andrea andrew andy angela angie anita ann anna anne annie anthony antonio april arthur avery
ashley audrey austin ava barbara barry beatriz ben benjamin bernard beth betty beverly bill billy bob bobby bonnie
brad bradley brandon brenda brian brittany brooke bruce bryan caitlin calvin cameron carl carla carlos carmen carol
caroline carolyn carrie casey catherine cathy charles charlie charlotte chad chelsea cheryl chloe chris christian
christina christine christopher cindy claire clara clarence claudia colin connie craig crystal curtis cynthia daisy
dale dan dana daniel danielle danny darlene darren dave david dawn dean debbie deborah debra denise dennis derek
diana diane dolores donald donna doris dorothy douglas dylan earl ed eddie edgar edith edward eileen elaine eleanor
elena eli elijah elizabeth ella ellen emily emma eric erica erik erin ernest esther ethan eugene eva evan evelyn
faith felix fernando frances francisco frank fred gabriel gail gary gavin george gerald gina gladys gloria grace
greg gregory hailey hannah harold harry hazel heather helen henry holly howard hunter ian irene isaac isabel
isabella jack jackie jacob jacqueline jade jaime james jamie jane janet janice jared jasmine jason javier jay jean
jeff jeffrey jennifer jenny jeremy jerry jesse jessica jesus jill jim jimmy joan joann joanne joe joel john johnny
jon jonathan jordan jorge jose joseph josh joshua joy joyce juan judith judy julia julie justin karen karl kate
katherine kathleen kathryn kathy katie kayla keith kelly ken kenneth kevin kim kimberly kristen kyle larry laura
lauren lawrence leah lee leo leon leslie liam lily linda lisa logan lois lori louis louise lucas lucy luis luke
lydia lynn madison maggie manuel marcus margaret maria marie marilyn mario marion mark marsha martha martin mary
mason matt matthew maureen max megan melanie melissa mia michael michelle miguel mike mildred miles monica morgan
nancy naomi natalie nathan neil nicholas nick nicole noah nora norma olivia oscar owen pamela patricia patrick paul
paula pedro peggy peter phil philip phyllis rachel ralph ramon randy ray raymond rebecca regina renee rhonda ricardo
richard rick ricky rita rob robert roberto robin rodney roger ron ronald rosa rose ruby russell ruth ryan sally sam
samantha samuel sandra sara sarah scott sean sergio seth shannon sharon shawn sheila shirley sofia sophia stacy
stephanie stephen steve steven sue susan suzanne sydney tammy tanya tara ted teresa terry theresa thomas tiffany tim
timothy tina todd tom tommy tony tracy travis tyler valerie vanessa veronica victor victoria vincent virginia walter
wanda wayne wendy william willie yolanda yvonne zachary zoe
`;

export const FIRST_NAMES = new Set(WORDS.split(/\s+/).filter(Boolean));

/** True when the word is a common first name ("José" and "JOSE" count as jose). */
export function isCommonFirstName(word) {
    return FIRST_NAMES.has(String(word || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]/g, ''));
}
