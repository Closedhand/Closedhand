
with open(os.path.join(TRY, "result.json")) as f:
    told = json.load(f)
assert told["ok"], told
made, notes, before = convert(os.path.join(TRY, "after0.pdf"), "docx", TRY)
again = os.path.join(TRY, "again.pdf")
to_pdf(made[0], again)
lost = came_through(before, again)
assert not lost and words_in(again)[1]["mara"], lost
print(f"Converted in the sandbox computer in {time.time() - BEGAN:.0f} seconds.")
