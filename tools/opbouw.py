#!/usr/bin/env python3
"""Bouwt het programma 'Opbouw — Fullbody' (8 weken, 3x per week) en zet het als eerste
programma in DATA in index.html. Opnieuw draaien vervangt de vorige versie.

Uitgangspunten: blessuregevoelige knieën (vocht na lang lopen) en overbelaste pezen in
handen/onderarmen. Dus: geen sprongen, beperkte kniebuiging, isometrische kniewerk,
neutrale grepen, straps bij trekken, lichte excentrische pols/onderarm-oefeningen.
"""
import json
import pathlib
import urllib.parse

ROOT = pathlib.Path(__file__).resolve().parent.parent
INDEX = ROOT / "index.html"

# Per week: sets voor hoofdoefeningen, reps, RPE, label van de week.
WEEKS = {
    1: dict(sets=2, reps="12-15", rpe="6", hit="Week 1 · wennen: licht, techniek, nog 4 reps over"),
    2: dict(sets=2, reps="12-15", rpe="6-7", hit="Week 2 · iets zwaarder, nog 3–4 reps over"),
    3: dict(sets=3, reps="10-12", rpe="7", hit="Week 3 · derde set erbij"),
    4: dict(sets=3, reps="10-12", rpe="7", hit="Week 4 · zelfde opzet, gewicht omhoog waar het makkelijk ging"),
    5: dict(sets=3, reps="8-12", rpe="7-8", hit="Week 5 · zwaarder, nog 2–3 reps over"),
    6: dict(sets=3, reps="8-10", rpe="8", hit="Week 6 · zwaarste week, nog 2 reps over"),
    7: dict(sets=2, reps="10-12", rpe="6", hit="Week 7 · lichte week (deload): herstel voor pezen en knieën"),
    8: dict(sets=3, reps="8-10", rpe="8", hit="Week 8 · test: noteer je gewichten — daarna start je Basisprogramma"),
}


def yt(q):
    return "https://www.youtube.com/results?search_query=" + urllib.parse.quote_plus(q + " exercise technique")


KNEE = "Knie: werk alleen in een pijnvrij bereik. Pijn tot 3 op 10 die binnen 24 uur weg is, is oké; erger of vocht = volgende keer lichter of minder diep."
GRIP = "Onderarmen: houd de greep ontspannen en gebruik lifting straps zodra je je onderarmen meer voelt dan je rug."


def main_ex(name, muscle, equip, howto, notes, goal="Techniek & opbouw", rest="90 sec", q=None):
    return dict(kind="main", name=name, muscle=muscle, equip=equip, howto=howto, notes=notes, goal=goal, rest=rest, q=q or name)


def acc_ex(name, muscle, equip, howto, notes, plan, rest="60 sec", goal="Pees & stabiliteit", q=None):
    """plan(w) -> (sets, reps, rpe)"""
    return dict(kind="acc", name=name, muscle=muscle, equip=equip, howto=howto, notes=notes, plan=plan, rest=rest, goal=goal, q=q or name)


def iso_hold(w):
    secs = {1: 30, 2: 30, 3: 40, 4: 45, 5: 45, 6: 50, 7: 30, 8: 50}[w]
    return (3 if w not in (1, 7) else 2, f"{secs} sec", "6-7")


def wrist(w):
    return (2 if w in (1, 2, 7) else 3, "15", "5-6")


def core(w):
    return (2 if w in (1, 2, 7) else 3, "8-10/kant", "7")


def arms(w):
    return (2 if w in (1, 2, 7) else 3, "15-20", "6" if w in (1, 2, 7) else "7")


def calves(w):
    return (2 if w in (1, 2, 7) else 3, "12-15", "7")


DAY_A = [
    main_ex("Leg press (feet high)", "Upper legs", "machine",
            "Voeten hoog en op heupbreedte op het platform: zo gaat er minder druk op de knieën en meer op bilspieren en hamstrings. "
            "Zak gecontroleerd in 3 tellen tot je knieën ongeveer 90 graden staan (niet dieper), duw daarna rustig terug zonder je knieën op slot te zetten. "
            "De onderrug blijft de hele tijd tegen de rugleuning.",
            [KNEE, "Knieën wijzen dezelfde kant op als je tenen — laat ze niet naar binnen vallen."], q="leg press high foot placement"),
    main_ex("Lat pulldown (neutral grip)", "Back", "cable",
            "Gebruik de V-greep of parallelle handgrepen (handpalmen naar elkaar). Borst omhoog, trek de handgrepen naar je bovenborst door je ellebogen naar je heupen te brengen. "
            "Denk 'ellebogen trekken', niet 'handen trekken'. Gecontroleerd terug tot je armen bijna gestrekt zijn.",
            [GRIP, "Niet achterover hangen om meer gewicht te halen."], q="neutral grip lat pulldown"),
    main_ex("Machine chest press (neutral grip)", "Chest", "machine",
            "Stel de stoel zo in dat de handgrepen op borsthoogte zitten. Neutrale greep (duimen omhoog) is vriendelijker voor ellebogen en polsen. "
            "Duw in 1–2 tellen uit zonder je ellebogen op slot te zetten en laat in 3 tellen terugkomen.",
            ["Polsen recht houden — niet laten doorknikken naar achteren."], q="machine chest press neutral grip"),
    main_ex("Seated leg curl", "Upper legs", "machine",
            "Stel de machine zo af dat je knie precies bij het draaipunt zit. Krul de hakken onder je door, knijp kort en laat in 3 tellen terugkomen. "
            "Sterke hamstrings ontlasten je knie bij lopen en hardlopen.",
            ["Niet met je heupen omhoog komen om het gewicht te verplaatsen."], q="seated leg curl"),
    main_ex("Seated cable row (V-grip)", "Back", "cable",
            "Zit rechtop met licht gebogen knieën. Trek de V-greep naar je navel, schouderbladen naar elkaar en omlaag, en laat gecontroleerd terug. "
            "De romp blijft stil — niet meezwaaien.",
            [GRIP], q="seated cable row v grip"),
    acc_ex("Wall sit (isometric)", "Upper legs", "bodyweight",
           "Rug tegen de muur, zak tot je knieën ongeveer 60–90 graden staan (zo ver als pijnvrij gaat) en houd die positie vast. "
           "Statisch (isometrisch) werk versterkt de pees onder de knieschijf zonder dat het gewricht veel beweegt — goed voor knieën die snel opspelen.",
           [KNEE, "Te zwaar? Minder diep zakken. Te makkelijk? Houd een schijf op je schoot."], iso_hold, rest="90 sec", q="wall sit"),
    acc_ex("Dead bug", "Abs", "bodyweight",
           "Lig op je rug, armen omhoog, knieën in 90 graden. Strek langzaam de tegenovergestelde arm en het tegenovergestelde been uit, terwijl je onderrug plat op de grond blijft. Terug en wissel.",
           ["De onderrug blijft plat — dat is belangrijker dan hoe ver je strekt."], core, q="dead bug"),
    acc_ex("Eccentric wrist extension", "Forearms", "dumbbell",
           "Onderarm op je bovenbeen of een bank, handpalm naar beneden, hele lichte dumbbell (1–4 kg). Breng de pols met je andere hand omhoog "
           "en laat hem in 4 tellen zelf zakken. Dit is herstelwerk voor overbelaste pezen aan de buitenkant van de elleboog/onderarm.",
           ["Licht! Pijn mag hooguit 3 op 10 zijn en moet de volgende dag weg zijn.", "Doe beide armen."], wrist, rest="45 sec", q="eccentric wrist extension tennis elbow"),
]

DAY_B = [
    main_ex("Goblet box squat (high box)", "Upper legs", "dumbbell",
            "Houd een dumbbell rechtop tegen je borst (handpalmen eronder, niet knijpen). Zak gecontroleerd tot je zacht op een hoge bank of box zit, "
            "kort pauze, en kom met je hele voet duwend weer omhoog. De box bepaalt de diepte zodat je knieën niet te ver buigen.",
            [KNEE, "Box later pas lager zetten, als het 2 weken pijnvrij gaat."], q="goblet box squat"),
    main_ex("Chest-supported dumbbell row (neutral)", "Back", "dumbbell",
            "Lig met je borst op een schuine bank (30–45 graden). Dumbbells met handpalmen naar elkaar, trek de ellebogen langs je lichaam omhoog en laat in 3 tellen zakken. "
            "Je onderrug wordt hier niet belast.",
            [GRIP], q="chest supported dumbbell row"),
    main_ex("Incline dumbbell press (neutral grip)", "Chest", "dumbbell",
            "Bank op 30 graden. Druk de dumbbells omhoog met de handpalmen naar elkaar, laat ze in 3 tellen zakken tot naast je borst. "
            "Neutrale greep spaart schouders, ellebogen en polsen.",
            ["Kies gewichten die je makkelijk op je knieën kunt opzetten — zware dumbbells oppakken belast je onderarmen."], q="neutral grip incline dumbbell press"),
    main_ex("Hip thrust (machine or bench)", "Glutes", "machine",
            "Bovenrug tegen een bank of in de machine, voeten plat. Duw je heupen omhoog tot je lichaam van schouders tot knieën een rechte lijn is, knijp je billen 1 tel samen en zak gecontroleerd. "
            "Sterke bilspieren houden je knie beter in lijn bij lopen.",
            ["Kin licht naar de borst, niet je onderrug hol trekken."], q="hip thrust"),
    acc_ex("Dumbbell lateral raise", "Shoulders", "dumbbell",
           "Lichte dumbbells, armen licht gebogen. Til zijwaarts tot schouderhoogte, kort pauze, en zak in 3 tellen.",
           ["Niet zwaaien — licht gewicht is hier genoeg."], arms, q="dumbbell lateral raise"),
    acc_ex("Standing calf raise", "Lower legs", "machine",
           "Op de rand van een plateau of in de machine. Kom helemaal op je tenen, 1 tel vasthouden, zak in 3 tellen tot een lichte rek. "
           "Sterke kuiten en achillespezen vangen de klappen van hardlopen op.",
           ["Langzaam zakken is het belangrijkste deel."], calves, q="standing calf raise"),
    acc_ex("Pallof press", "Abs", "cable",
           "Sta zijwaarts naast de kabel op borsthoogte. Druk de handgreep recht voor je uit en houd 2 tellen vast zonder dat je romp meedraait. Terug en herhaal; daarna de andere kant.",
           ["Hoe verder je van de kabel staat, hoe zwaarder."], core, q="pallof press"),
    acc_ex("Eccentric wrist flexion", "Forearms", "dumbbell",
           "Onderarm op je bovenbeen, handpalm naar boven, hele lichte dumbbell. Breng de pols met je andere hand omhoog en laat hem in 4 tellen zelf zakken. "
           "Dit versterkt de pezen aan de binnenkant van elleboog en onderarm.",
           ["Licht! Pijn hooguit 3 op 10, de volgende dag weg."], wrist, rest="45 sec", q="eccentric wrist flexion golfers elbow"),
]

DAY_C = [
    main_ex("Step-up (low box)", "Upper legs", "bodyweight",
            "Box van ongeveer 30 cm. Zet je hele voet op de box en duw jezelf omhoog met dat been (niet afzetten met je achterste voet). "
            "Langzaam weer naar beneden in 3 tellen. Eerst zonder gewicht; later een gewichtsvest of lichte dumbbells met straps.",
            [KNEE, "Knie blijft boven je voet, niet naar binnen."], goal="Techniek & kniecontrole", q="step up low box"),
    main_ex("Machine high row (neutral grip)", "Back", "machine",
            "Borst tegen het kussen, neutrale handgrepen. Trek de ellebogen naar achteren en omlaag, knijp je schouderbladen samen en laat in 3 tellen terug.",
            [GRIP], q="machine high row"),
    main_ex("Machine shoulder press (neutral grip)", "Shoulders", "machine",
            "Stel de stoel zo in dat de handgrepen op schouderhoogte beginnen. Druk omhoog zonder je ellebogen op slot te zetten en zak in 3 tellen.",
            ["Rug tegen de leuning, niet hol trekken."], q="machine shoulder press neutral grip"),
    main_ex("45° back extension", "Lower back", "bodyweight",
            "Heupen net over het kussen. Zak met een rechte rug voorover en kom omhoog door je billen aan te spannen tot je lichaam één lijn is — niet verder achterover.",
            ["Te makkelijk? Houd een schijf tegen je borst."], q="45 degree back extension"),
    acc_ex("Leg extension (slow tempo)", "Upper legs", "machine",
           "Licht gewicht. Strek je benen in 3 tellen, houd 2 tellen vast, en laat in 4 tellen zakken. Gebruik alleen het bereik dat pijnvrij is. "
           "Langzaam, zwaar-genoeg werk is een van de beste manieren om de kniepees sterker te maken.",
           [KNEE], lambda w: (2 if w in (1, 2, 7) else 3, "12-15", "6-7"), rest="75 sec", goal="Kniepees versterken", q="leg extension slow tempo"),
    acc_ex("Cable face pull (rope)", "Shoulders", "cable",
           "Kabel op ooghoogte, touw. Trek het touw naar je gezicht, ellebogen hoog en handen naar buiten. Kort vasthouden, gecontroleerd terug.",
           ["Licht en netjes — dit is voor gezonde schouders, niet om zwaar te gaan."], arms, q="cable face pull"),
    acc_ex("Rope hammer curl (cable)", "Arms", "cable",
           "Kabel laag, touw, handpalmen naar elkaar. Krul omhoog zonder je ellebogen naar voren te brengen, laat in 3 tellen zakken. "
           "De neutrale greep spaart de pezen in je onderarm.",
           ["Licht houden: armen trainen we in deze fase rustig om je pezen te sparen."], arms, q="rope hammer curl"),
    acc_ex("Side plank", "Abs", "bodyweight",
           "Op je onderarm en de zijkant van je voet (of je knieën als dat nog te zwaar is). Heupen omhoog, lichaam in een rechte lijn, rustig doorademen.",
           ["Houd de tijd vast die je met nette vorm haalt."],
           lambda w: (2 if w in (1, 2, 7) else 3, {1: "20 sec", 2: "25 sec", 3: "30 sec", 4: "35 sec", 5: "40 sec", 6: "45 sec", 7: "30 sec", 8: "45 sec"}[w] + "/kant", "7"),
           q="side plank"),
]

DAYS = [("MONDAY", "Fullbody A", DAY_A), ("WEDNESDAY", "Fullbody B", DAY_B), ("FRIDAY", "Fullbody C", DAY_C)]


def build_ex(spec, w):
    W = WEEKS[w]
    if spec["kind"] == "main":
        sets, reps, rpe = W["sets"], W["reps"], W["rpe"]
        if w == 1:
            example = "Begin licht: kies een gewicht waarmee je makkelijk 15 nette herhalingen haalt. Liever te licht dan te zwaar."
        elif w == 7:
            example = "Lichte week: neem ongeveer 70% van je gewicht van week 6. Je hoort fris uit de training te komen."
        elif w == 8:
            example = "Testweek: werk op naar een gewicht waarbij je nog 2 nette herhalingen over hebt, en noteer het. Dat is je startpunt voor het Basisprogramma."
        else:
            example = "Haal je de bovenkant van de herhalingen met nog reps over? Volgende keer een stapje zwaarder (2–2,5 kg, of 1 stand op de machine)."
    else:
        sets, reps, rpe = spec["plan"](w)
        example = "Rustig opbouwen: eerst de tijd of het aantal herhalingen omhoog, pas daarna wat gewicht erbij."
    return dict(
        name=spec["name"], muscle=spec["muscle"], sets=sets, reps=reps, rpe=rpe,
        goal=spec["goal"], rest=spec["rest"], equip=spec["equip"], howto=spec["howto"],
        notes=list(spec["notes"]), hit=None, example=example, video=yt(spec["q"]),
    )


def program():
    weeks = []
    for w in range(1, 9):
        days = [dict(dow=dow, label=label, exercises=[build_ex(s, w) for s in specs]) for dow, label, specs in DAYS]
        weeks.append(dict(n=w, hit=WEEKS[w]["hit"], days=days))
    return dict(
        id="opbouw", name="Opbouw — Fullbody", weeksN=8,
        focus="Rustig herstarten: 3× fullbody, knie- en peesvriendelijk, met lopen en fietsen ernaast",
        styleTag="Fullbody 3×", tagline="Eigen opbouw · 8 weken · 3× per week",
        light=True,
        mSplit="<p>Drie keer per week fullbody: <strong>maandag A · woensdag B · vrijdag C</strong>. Op dinsdag, donderdag en zaterdag doe je cardio volgens het "
               "<strong>Opbouwplan</strong> (hardlopen in stappen, fietsen), zondag is rust (wel wandelen voor je stappen).</p>"
               "<p>Elke training raakt benen, rug, borst/schouders en romp, plus een korte oefening voor knieën en onderarmen. Zo krijgen je pezen vaak een kleine prikkel in plaats van af en toe een grote klap.</p>",
        mOverload="<p>Week 1–2 licht (RPE 6: nog 4 herhalingen over), week 3–6 elke week iets zwaarder tot RPE 8, week 7 een lichte week, week 8 een test.</p>"
                  "<p>Regel: haal je de bovenkant van de herhalingen met nette vorm? Dan de volgende keer een klein stapje zwaarder. "
                  "<strong>Pezen passen zich langzamer aan dan spieren</strong> — daarom bouwen we bewust trager op dan je kracht zou toelaten.</p>"
                  "<p><strong>Knieën:</strong> geen sprongen, beperkte diepte, isometrisch werk (wall sit) en langzame leg extensions om de kniepees sterker te maken. "
                  "<strong>Onderarmen/handen:</strong> neutrale grepen, straps bij trekoefeningen, geen zware curls met een rechte stang, en lichte excentrische polsoefeningen.</p>",
        mRest="<p>Hoofdoefeningen 90 sec · kniewerk 75–90 sec · romp en onderarmen 45–60 sec.</p>",
        mDeload="<p>Week 7 is een lichte week: 2 sets op ongeveer 70% van je gewicht. Week 8 test je je gewichten — dat wordt je startpunt voor het Basisprogramma.</p>"
                "<p><strong>Signalen om terug te schakelen:</strong> vocht in je knie, pijn die de volgende ochtend erger is, of tintelingen/pijn in je onderarm bij het knijpen. "
                "Doe dan die oefening lichter of sla hem een keer over. Komt het vocht in je knie terug, laat het dan nakijken door je huisarts of een fysiotherapeut.</p>",
        weeks=weeks,
    )


def main():
    html = INDEX.read_text(encoding="utf-8")
    lines = html.split("\n")
    idx = next(i for i, l in enumerate(lines) if l.startswith("const DATA = "))
    raw = lines[idx][len("const DATA = "):].rstrip(";")
    data = json.loads(raw)
    data["programs"] = [p for p in data["programs"] if p["id"] != "opbouw"]
    data["programs"].insert(0, program())
    lines[idx] = "const DATA = " + json.dumps(data, ensure_ascii=False, separators=(",", ":")) + ";"
    INDEX.write_text("\n".join(lines), encoding="utf-8")
    n = sum(len(d["exercises"]) for w in data["programs"][0]["weeks"] for d in w["days"])
    print(f"Opbouw-programma geplaatst: 8 weken, {n} oefeningen")


if __name__ == "__main__":
    main()
