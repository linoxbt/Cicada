// The two programs the system prompt teaches with (SPEC §7, A4). Both parse with zero errors
// against the trimmed library; Example 2 merged onto Example 1 also parses with zero errors.
// Tests in this package hold those guarantees.

/** Example 1: the first screen of the demo. */
export const EXAMPLE_FIRST_SCREEN = `root = Stack([hdr, frm, ok])
hdr = CardHeader("Register household", "Flood relief, Ward 4")
$nm = ""
$ph = ""
$sz = "1"
$nd = "food"
frm = Form("reg", btns, [fNm, fPh, fSz, fNd])
fNm = FormControl("Head of household", Input("nm", "Full name", "text", {required: true}, $nm))
fPh = FormControl("Phone", Input("ph", "080", "text", null, $ph))
fSz = FormControl("People", Select("sz", [SelectItem("1", "1"), SelectItem("3", "2-4"), SelectItem("5", "5+")], null, null, $sz))
fNd = FormControl("Urgent need", Select("nd", [SelectItem("food", "Food"), SelectItem("water", "Water"), SelectItem("med", "Medical"), SelectItem("shelter", "Shelter")], null, null, $nd))
reg = Mutation("register_household", {name: $nm, phone: $ph, size: $sz, need: $nd})
btns = Buttons([Button("Register", Action([@Run(reg), @ToAssistant("Registered household", {need: $nd})]), "primary")])
ok = reg.status == "success" ? Callout("success", "Registered", "Packs: " + ($sz == "5" ? "3" : $sz == "3" ? "2" : "1")) : null`;

/** Example 2: an edit-mode patch after the Register action. `root` keeps `frm` (A4). */
export const EXAMPLE_PATCH = `root = Stack([hdr, frm, ok, cl])
cq = Query("list_clinics", {need: $nd}, {rows: []})
cl = Table([Col("Clinic", cq.rows.name), Col("km", cq.rows.km, "number")])`;
