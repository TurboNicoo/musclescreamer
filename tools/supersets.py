#!/usr/bin/env python3
"""Geeft elke superset in DATA een eigen, volledige uitleg per oefening (veld `parts`).

Bron per oefening: (1) dezelfde oefening los in het Basisprogramma/Opbouw (Nederlandse tekst),
(2) anders de tekst hieronder in EXTRA. De oorspronkelijke gecombineerde uitleg blijft in `howto`.
Opnieuw draaien is veilig.
"""
import json
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parent.parent
INDEX = ROOT / "index.html"

EXTRA = {
    "close-grip barbell skullcrusher": ("Lig op een vlakke bank met een EZ-stang of rechte stang, handen op schouderbreedte, armen gestrekt boven je borst. Laat de stang in 3 tellen zakken richting je voorhoofd door alleen je ellebogen te buigen; je bovenarmen blijven stil en wijzen naar het plafond. Strek terug tot bijna gestrekt zonder je ellebogen op slot te zetten.", ["Ellebogen naar binnen houden, niet laten uitwaaieren.", "Last van je ellebogen? Gebruik de EZ-stang of dumbbells."]),
    "seated dumbbell overhead extension": ("Zit rechtop op een bank met rugleuning en houd één dumbbell met beide handen onder het bovenste blad vast, armen gestrekt boven je hoofd. Laat de dumbbell gecontroleerd achter je hoofd zakken tot je een goede rek in je triceps voelt, en strek terug omhoog. Je bovenarmen blijven dicht bij je hoofd.", ["Rug tegen de leuning, niet hol trekken.", "Begin licht: de gestrekte positie belast de elleboog flink."]),
    "standing barbell overhead press": ("Sta met je voeten op heupbreedte, stang op je bovenborst, handen net buiten schouderbreedte. Span je billen en buik aan en druk de stang recht omhoog; breng je hoofd iets naar achteren zodat de stang er langs kan, en daarna weer onder de stang. Laat gecontroleerd zakken naar je bovenborst.", ["Niet achterover leunen om het gewicht omhoog te krijgen — dan is het te zwaar."]),
    "standing standing barbell overhead press": ("Sta met je voeten op heupbreedte, stang op je bovenborst, handen net buiten schouderbreedte. Span je billen en buik aan en druk de stang recht omhoog; breng je hoofd iets naar achteren zodat de stang er langs kan, en daarna weer onder de stang. Laat gecontroleerd zakken naar je bovenborst.", ["Niet achterover leunen om het gewicht omhoog te krijgen — dan is het te zwaar."]),
    "seated ez-bar overhead extension": ("Zit rechtop met een EZ-stang (smalle greep op de schuine stukken) gestrekt boven je hoofd. Laat de stang achter je hoofd zakken door alleen je ellebogen te buigen, tot je een rek in je triceps voelt, en strek terug. Bovenarmen blijven zo stil mogelijk naast je hoofd.", ["Ellebogen niet ver naar buiten laten zakken."]),
    "weighted dip": ("Doe een dipgordel met gewicht om of klem een dumbbell tussen je voeten. Steun met gestrekte armen tussen de dipstangen, zak gecontroleerd tot je bovenarmen ongeveer evenwijdig aan de grond zijn en druk krachtig terug omhoog. Licht voorover = meer borst, rechtop = meer triceps.", ["Pijn voor in de schouder? Minder diep zakken of terug naar lichaamsgewicht."]),
    "cable rope face pull": ("Zet de kabel op ooghoogte met een touw. Pak het touw met je duimen naar achteren en trek het naar je gezicht, ellebogen hoog, terwijl je de uiteinden van het touw uit elkaar trekt. Knijp je schouderbladen kort samen en laat gecontroleerd terug.", ["Licht gewicht en nette uitvoering — dit is schouderonderhoud, geen krachtoefening."]),
    "cable pushdown": ("Sta voor de hoge katrol met een rechte stang of V-greep, ellebogen tegen je zij. Duw de greep omlaag tot je armen gestrekt zijn, knijp je triceps 1 tel aan en laat gecontroleerd terugkomen tot je onderarmen ongeveer horizontaal zijn. Je bovenarmen bewegen niet.", ["Niet met je romp over de greep gaan hangen."]),
    "standing dumbbell front raise": ("Sta rechtop met een dumbbell in elke hand voor je bovenbenen. Til de dumbbells met licht gebogen armen voor je uit omhoog tot schouderhoogte, kort pauze, en laat in 3 tellen zakken. Afwisselend of samen.", ["Niet zwaaien met je rug; licht gewicht is genoeg."]),
    "close-grip lat pulldown": ("Gebruik de V-greep of een smalle greep aan de lat pulldown. Borst omhoog, trek de greep naar je bovenborst door je ellebogen langs je lichaam naar beneden te brengen, en laat gecontroleerd terug tot je armen bijna gestrekt zijn.", ["Denk aan ellebogen omlaag trekken, niet aan handen."]),
    "standing reverse-grip barbell curl": ("Sta rechtop met de stang in een bovenhandse greep (handruggen naar voren) op schouderbreedte. Krul de stang omhoog met je ellebogen tegen je zij en laat gecontroleerd zakken. Traint je onderarmen en de brachialis.", ["Belastend voor de pezen van je onderarm: licht beginnen, bij klachten vervangen door rope hammer curls."]),
    "cable chest press": ("Sta midden tussen twee kabels op borsthoogte, één voet iets naar voren. Druk de handgrepen recht naar voren tot je armen bijna gestrekt zijn en laat ze gecontroleerd terugkomen tot naast je borst.", ["Romp stil houden, niet meeduwen met je heupen."]),
    "standing cable chest press": ("Sta midden tussen twee kabels op borsthoogte, één voet iets naar voren. Druk de handgrepen recht naar voren tot je armen bijna gestrekt zijn en laat ze gecontroleerd terugkomen tot naast je borst.", ["Romp stil houden, niet meeduwen met je heupen."]),
    "bent-over cable pullover": ("Sta voor de hoge katrol met een touw of rechte stang, buig vanuit je heupen voorover met een rechte rug. Trek met (bijna) gestrekte armen de greep in een boog naar je bovenbenen en laat gecontroleerd terug tot je een rek in je lats voelt.", ["Armen blijven gestrekt; de beweging komt uit je schouders."]),
    "dumbbell hammer curl": ("Sta rechtop met een dumbbell in elke hand, handpalmen naar elkaar (duimen omhoog). Krul de dumbbells omhoog met je ellebogen tegen je zij en laat in 3 tellen zakken. Deze neutrale greep spaart de pezen van je onderarm en traint ook de brachialis.", ["Niet zwaaien; liever lichter en netjes."]),
    "leg press (brede stand)": ("Zet je voeten breed op het platform, tenen licht naar buiten. Laat het platform gecontroleerd zakken tot je knieën ongeveer 90 graden staan en duw terug zonder je knieën op slot te zetten. Meer nadruk op bilspieren en de binnenkant van je bovenbenen.", ["Knieën wijzen dezelfde kant op als je tenen.", "Onderrug blijft tegen de leuning."]),
    "leg press (smalle stand)": ("Zet je voeten dicht bij elkaar midden op het platform. Laat het platform gecontroleerd zakken tot je knieën ongeveer 90 graden staan en duw terug zonder je knieën op slot te zetten. Meer nadruk op de voorkant van je bovenbenen.", ["Deze stand belast je knieën meer; bij knieklachten liever de brede of hoge voetstand."]),
    "ez-bar front raise": ("Sta rechtop met een EZ-stang voor je bovenbenen. Til de stang met licht gebogen armen voor je uit omhoog tot schouderhoogte en laat in 3 tellen zakken.", ["Niet met je rug meezwaaien."]),
    "bodyweight tricep dip": ("Steun met gestrekte armen tussen de dipstangen, blijf rechtop met je ellebogen dicht langs je lichaam. Zak gecontroleerd tot ongeveer 90 graden in je ellebogen en druk terug omhoog tot bijna gestrekt.", ["Schouders omlaag houden, niet naar je oren trekken.", "Te zwaar? Gebruik de dip-machine met ondersteuning."]),
    "seated overhead dumbbell triceps extension": ("Zit rechtop met rugleuning en houd één dumbbell met beide handen boven je hoofd. Laat hem gecontroleerd achter je hoofd zakken door je ellebogen te buigen en strek terug omhoog. Bovenarmen blijven naast je hoofd.", ["Begin licht; de gestrekte positie belast je ellebogen."]),
    "bent-over dumbbell rear delt raise": ("Buig vanuit je heupen voorover met een rechte rug (of lig met je borst op een schuine bank), dumbbells onder je schouders. Til de dumbbells met licht gebogen armen zijwaarts omhoog tot schouderhoogte en laat in 3 tellen zakken.", ["Licht gewicht; voel het in de achterkant van je schouder, niet in je nek."]),
    "seated rear delt raise": ("Zit op het uiteinde van een bank en buig voorover tot je borst bijna op je bovenbenen ligt, dumbbells naast je kuiten. Til de dumbbells met licht gebogen armen zijwaarts omhoog en laat gecontroleerd zakken.", ["Niet met je romp omhoog komen om het gewicht te halen."]),
    "kettlebell walking lunge": ("Houd een kettlebell tegen je borst of twee langs je lichaam. Stap ver naar voren en zak tot je achterste knie net boven de grond is; je voorste knie blijft boven je voet. Duw je af en stap door met het andere been.", ["Bij knieklachten: korter stappen of vervangen door step-ups op een lage box."]),
    "smith machine calf raise": ("Sta met je voorvoeten op een verhoging onder de stang van de Smith-machine. Kom helemaal op je tenen, houd 1 tel vast en zak in 3 tellen tot een goede rek in je kuiten.", ["Langzaam zakken is het belangrijkste deel."]),
    "standing smith machine calf raise (heavy)": ("Sta met je voorvoeten op een verhoging onder de stang van de Smith-machine, met zwaarder gewicht. Kom helemaal op je tenen, houd 1 tel vast en zak in 3 tellen tot een goede rek. Lage herhalingen, volledige beweging.", ["Niet veren onderin; volledig stilstaan in de rek."]),
    "standing alternating dumbbell curl": ("Sta rechtop met een dumbbell in elke hand. Krul om de beurt een dumbbell omhoog en draai je pols tijdens het omhoog gaan naar buiten (handpalm omhoog). Laat gecontroleerd zakken voor je de andere arm doet.", ["Ellebogen blijven tegen je zij."]),
    "standing straight-arm cable pulldown": ("Sta voor de hoge katrol met een rechte stang of touw, armen gestrekt op schouderhoogte. Trek met gestrekte armen de greep in een boog omlaag tot je bovenbenen en laat gecontroleerd terug.", ["Licht voorover leunen, rug recht; de beweging komt uit je schouders."]),
    "standing single-arm cable pull": ("Sta zijwaarts of voor een kabel met één handgreep. Trek de greep met één arm naar je zij, elleboog langs je lichaam, en laat gecontroleerd terug tot je arm gestrekt is. Doe daarna de andere kant.", ["Romp stil houden, niet meedraaien."]),
    "hyperextension": ("Ga in het hyperextension-apparaat liggen met je heupen net over het kussen. Zak met een rechte rug voorover en kom omhoog door je billen en onderrug aan te spannen tot je lichaam één lijn is — niet verder achterover.", ["Rustig tempo; niet zwiepen."]),
    "standing cable fly": ("Sta tussen twee kabels op schouderhoogte, één voet iets naar voren. Breng je armen met een lichte buiging in een boog naar elkaar toe voor je borst, knijp kort, en laat ze gecontroleerd terug tot je een rek in je borst voelt.", ["Ellebogen in dezelfde lichte buiging houden."]),
    "cable face pull": ("Zet de kabel op ooghoogte met een touw. Trek het touw naar je gezicht met hoge ellebogen en trek de uiteinden uit elkaar, knijp je schouderbladen samen en laat gecontroleerd terug.", ["Licht en netjes — goed voor gezonde schouders."]),
    "seated dumbbell curl": ("Zit rechtop met een dumbbell in elke hand en je armen gestrekt langs je lichaam. Krul de dumbbells omhoog (samen of om de beurt) zonder je ellebogen naar voren te brengen en laat in 3 tellen zakken.", ["Zittend kun je niet zwaaien: houd het gewicht eerlijk."]),
    "incline dumbbell fly": ("Lig op een bank op 30 graden met de dumbbells boven je borst, handpalmen naar elkaar, armen licht gebogen. Laat de dumbbells in een boog naar buiten zakken tot je een rek in je borst voelt en breng ze in dezelfde boog terug.", ["Niet te diep; stop waar je schouder nog comfortabel is."]),
    "hack squat machine": ("Ga met je rug tegen het kussen staan, voeten op schouderbreedte iets naar voren op het platform. Zak gecontroleerd tot ongeveer 90 graden in je knieën en duw terug via je hele voet, zonder je knieën op slot te zetten.", ["Bij knieklachten: voeten hoger plaatsen en minder diep zakken."]),
    "kettlebell goblet squat": ("Houd een kettlebell aan de hoorns tegen je borst. Zak tussen je knieën door met een rechte rug, knieën in de richting van je tenen, en kom terug omhoog via je hele voet.", ["Bij knieklachten: zak naar een box zodat de diepte vast ligt."]),
    "single-leg dumbbell rdl": ("Sta op één been met een dumbbell in de andere hand. Scharnier vanuit je heup naar voren terwijl je vrije been naar achteren gaat, rug recht, tot je een rek in je hamstring voelt. Kom terug omhoog door je bil aan te spannen.", ["Houd je heupen recht naar de grond gericht, niet openklappen.", "Steun met je vrije hand licht tegen een rek voor balans."]),
    "cable rear delt fly": ("Sta tussen twee hoge kabels en pak de rechter kabel met je linkerhand en andersom (gekruist). Trek met licht gebogen armen naar buiten en achteren tot je armen gespreid zijn, en laat gecontroleerd terug.", ["Licht gewicht; voel het achterin je schouder."]),
    "cable curl": ("Sta voor de lage katrol met een rechte of EZ-greep. Krul de greep omhoog met je ellebogen tegen je zij, knijp kort en laat gecontroleerd zakken. De kabel geeft spanning over de hele beweging.", ["Bij klachten aan je onderarm: gebruik een touw met neutrale greep."]),
    "high cable cross-over": ("Zet beide kabels hoog. Stap naar voren, licht voorovergeleund, en breng de handgrepen in een boog omlaag naar elkaar toe voor je heupen. Knijp je borst samen en laat gecontroleerd terug tot een goede rek.", ["Ellebogen in een lichte, vaste buiging."]),
    "barbell front raises": ("Sta rechtop met een stang in een bovenhandse greep voor je bovenbenen. Til de stang met licht gebogen armen voor je uit tot schouderhoogte en laat in 3 tellen zakken.", ["Niet meezwaaien met je rug."]),
    "spider crawls": ("Spider crawls zijn een vorm van partiële zijwaartse raises: begin met de dumbbells naast je, til ze zijwaarts een klein stukje op en 'kruip' in korte, gecontroleerde stappen steeds een stukje hoger tot schouderhoogte, en weer terug. Constante spanning op de zijkant van je schouder.", ["Heel licht gewicht; het gaat om de brand, niet om kilo's."]),
    "dumbell side raises": ("Sta rechtop met een dumbbell in elke hand naast je lichaam. Til je armen met een lichte buiging zijwaarts op tot schouderhoogte, kort pauze, en laat in 3 tellen zakken.", ["Niet zwaaien; je pinken mogen licht hoger zijn dan je duimen."]),
    "pronated dumbell flyes": ("Lig op een bank met de dumbbells boven je borst in een bovenhandse greep (handruggen naar je hoofd). Laat ze met licht gebogen armen in een boog naar buiten zakken tot een rek in je borst en breng ze terug.", ["Licht gewicht en niet te diep — deze greep belast je schouder meer."]),
    "incline barbell press": ("Lig op een bank op 30 graden, stang iets breder dan schouderbreedte. Laat de stang gecontroleerd zakken naar je bovenborst en druk terug omhoog tot bijna gestrekte armen.", ["Schouderbladen samen en omlaag houden op de bank."]),
    "rear delt swing": ("Buig voorover met een rechte rug en lichte dumbbells onder je schouders. Zwaai de dumbbells met een klein beetje momentum zijwaarts omhoog en laat ze gecontroleerd zakken — veel herhalingen voor de achterkant van je schouders.", ["Het momentum blijft klein; de beweging komt uit je schouders, niet uit je rug."]),
    "over and backs": ("Lig op een vlakke bank met een lichte dumbbell in elke hand, armen gestrekt boven je borst. Breng de dumbbells in een boog over je hoofd naar achteren tot een rek in je borst en lats, en terug naar boven je borst.", ["Licht gewicht en gecontroleerd; niet verder dan comfortabel voor je schouders."]),
    "e-z bar curls": ("Sta rechtop met een EZ-stang op de schuine stukken vast. Krul de stang omhoog met je ellebogen tegen je zij, knijp kort en laat in 3 tellen zakken. De EZ-stang is vriendelijker voor je polsen dan een rechte stang.", ["Niet met je romp zwaaien."]),
    "rope hammer curls": ("Sta voor de lage katrol met een touw, handpalmen naar elkaar. Krul het touw omhoog zonder je ellebogen naar voren te brengen en laat gecontroleerd zakken. De neutrale greep spaart de pezen van je onderarm.", ["Ellebogen blijven tegen je zij."]),
}


def norm(n):
    return re.sub(r"\s+", " ", n.strip().lower())


def cap1(s):
    s = s.strip()
    return s[:1].upper() + s[1:]


def main():
    html = INDEX.read_text(encoding="utf-8")
    lines = html.split("\n")
    idx = next(i for i, l in enumerate(lines) if l.startswith("const DATA = "))
    data = json.loads(lines[idx][len("const DATA = "):].rstrip(";"))
    lib = {}
    for p in data["programs"]:
        if p["id"] not in ("base13", "opbouw"):
            continue
        for w in p["weeks"]:
            for d in w["days"]:
                for e in d["exercises"]:
                    if re.search(r"superset with", e["name"], re.I):
                        continue
                    k = norm(e["name"])
                    if len(e.get("howto") or "") > len(lib.get(k, {}).get("howto", "")):
                        lib[k] = {"howto": e.get("howto") or "", "notes": e.get("notes") or [], "equip": e.get("equip")}
    missing, n = set(), 0
    for p in data["programs"]:
        for w in p["weeks"]:
            for d in w["days"]:
                for e in d["exercises"]:
                    m = re.match(r"^(.+?)\s+superset with\s+(.+)$", e["name"], re.I)
                    if not m:
                        continue
                    parts = []
                    for raw in (m.group(1), m.group(2)):
                        k = norm(raw)
                        if k in lib:
                            parts.append({"name": cap1(raw), "howto": lib[k]["howto"], "notes": lib[k]["notes"], "equip": lib[k]["equip"]})
                        elif k in EXTRA:
                            h, notes = EXTRA[k]
                            parts.append({"name": cap1(raw), "howto": h, "notes": notes})
                        else:
                            missing.add(k)
                    if len(parts) == 2:
                        e["parts"] = parts
                        n += 1
    if missing:
        raise SystemExit("Geen uitleg voor: " + ", ".join(sorted(missing)))
    lines[idx] = "const DATA = " + json.dumps(data, ensure_ascii=False, separators=(",", ":")) + ";"
    INDEX.write_text("\n".join(lines), encoding="utf-8")
    print(f"{n} supersets voorzien van uitleg per oefening")


if __name__ == "__main__":
    main()
