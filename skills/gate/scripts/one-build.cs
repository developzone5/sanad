// one-build.cs — puts the breaks of a red proof into C# files, each behind a switch (1.6.5 item T; one-build.mjs runs it).
//
// Arguments: <the SDK's Roslyn folder> <input.json> <output.json>. It reads the input, writes the output and touches no
// other file. Input: { mark, files: [{ file, lang, helper, text, breaks: [{ id, text }] }] }, where a break's `text` is the
// whole file as red-proof.mjs itself writes it with that break. Output: { files: [{ file, text }], own: { id: why } }.
//
// A break is switched only when the change lies inside ONE member body and the rest of the file stays the same code.
// Everything else, and every doubt, is in `own`: that break gets its own build. What the compiler refuses later goes there too.
//   { body }     becomes  { if (<no break is on>) { body } else { broken body } }
//   => value;    becomes  the same with `return value;`, whose conversion rules are those of `=> value`. A conditional
//                expression would choose one type for both sides, and with it another overload, in silence.
// 2026-12-22 (a changed first value of a field or property went behind a switch): such a value is no member body, so its
// break gets its own build. So does a break that changes how many lines its file has: in its own build every later line of
// the file moves, and code that reads its line number sees that.
// The original code stands first, on its own lines, and #line puts the numbers right after each inserted text, so a line
// number the product reads or prints is the one of the unchanged file. With `mark`, a broken body's lines are numbered from
// id * 100000 instead: the compiler's error lines then name the break at fault.
//
// With `move` in the input it takes the build's output to other copies of the same tree instead (class Output, at the end).
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Collections.Immutable;
using System.IO;
using System.Linq;
using System.Reflection.Metadata;
using System.Reflection.Metadata.Ecma335;
using System.Reflection.PortableExecutable;
using System.Runtime.CompilerServices;
using System.Runtime.Loader;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.Text;

static class OneBuild
{
    static int Main(string[] args)
    {
        // The parser is the one inside the installed SDK: no package is fetched.
        AssemblyLoadContext.Default.Resolving += (context, name) =>
        {
            var file = Path.Combine(args[0], name.Name + ".dll");
            return File.Exists(file) ? context.LoadFromAssemblyPath(file) : null;
        };
        var input = JsonNode.Parse(File.ReadAllText(args[1]));
        if (input["move"] != null) File.WriteAllText(args[2], Output.Move(input["move"]).ToJsonString());
        else Run(input, args[2]);
        return 0;
    }

    // Its own method, so its Roslyn types are looked up only after the handler above is set.
    [MethodImpl(MethodImplOptions.NoInlining)]
    static void Run(JsonNode input, string to)
    {
        var files = new JsonArray();
        var own = new JsonObject();
        foreach (var file in input["files"].AsArray())
        {
            var breaks = file["breaks"].AsArray().Select(b => ((int)b["id"], (string)b["text"])).ToList();
            var text = Switched((string)file["text"], breaks, (string)file["lang"], (string)file["helper"], (bool)input["mark"], own);
            if (text != null) files.Add(new JsonObject { ["file"] = (string)file["file"], ["text"] = text });
        }
        File.WriteAllText(to, new JsonObject { ["files"] = files, ["own"] = own }.ToJsonString());
    }

    // One file with its breaks behind switches, or null when none of them can be.
    static string Switched(string text, List<(int Id, string Text)> breaks, string lang, string helper, bool mark, JsonObject own)
    {
        string unsure = null;
        CompilationUnitSyntax root = null;
        if (!LanguageVersionFacts.TryParse(lang, out var version)) unsure = "the C# version of its project is not known";
        else if ((root = Parse(text, version)) == null) unsure = "its file does not parse on its own";
        // What #if leaves out depends on names only the build knows; a #line of the file would be moved.
        else if (root.GetFirstDirective(d => d is ConditionalDirectiveTriviaSyntax or LineOrSpanDirectiveTriviaSyntax) != null) unsure = "its file holds #if or #line";

        var bodies = new Dictionary<SyntaxNode, List<(int Id, SyntaxNode Body)>>();
        foreach (var (id, brokenText) in breaks)
        {
            SyntaxNode body = null, broken = null;
            var why = unsure ?? Place(root, text, brokenText, version, out body, out broken);
            if (why != null) { own[id.ToString()] = why; continue; }
            if (!bodies.TryGetValue(body, out var list)) bodies[body] = list = new();
            list.Add((id, broken));
        }
        if (bodies.Count == 0) return null;
        // From the last to the first, so the earlier places stay where they are.
        foreach (var (body, list) in bodies.OrderByDescending(b => b.Key.SpanStart))
        {
            var end = body is ArrowExpressionClauseSyntax ? body.Parent.GetLastToken().Span.End : body.Span.End;
            text = text[..body.SpanStart] + Switch(body, list, helper, mark) + $"\n#line {Line(body, end)}\n" + text[end..];
        }
        return text;
    }

    static CompilationUnitSyntax Parse(string text, LanguageVersion version)
    {
        var tree = CSharpSyntaxTree.ParseText(text, new CSharpParseOptions(version));
        return tree.GetDiagnostics().Any(d => d.Severity == DiagnosticSeverity.Error) ? null : tree.GetCompilationUnitRoot();
    }

    // Where the break is: the body that holds the whole change, and the same body with the break. Else why it is not switched.
    static string Place(CompilationUnitSyntax root, string text, string brokenText, LanguageVersion version, out SyntaxNode body, out SyntaxNode broken)
    {
        broken = null;
        int shorter = Math.Min(text.Length, brokenText.Length), head = 0, tail = 0;
        while (head < shorter && text[head] == brokenText[head]) head++;
        while (tail < shorter - head && text[^(tail + 1)] == brokenText[^(tail + 1)]) tail++;
        var change = TextSpan.FromBounds(head, text.Length - tail);
        var at = body = root.DescendantNodes().LastOrDefault(n => IsBody(n) && n.Span.Contains(change));
        if (at == null) return "it is not inside one member body";

        var brokenRoot = Parse(brokenText, version);
        if (brokenRoot == null) return "its file does not parse with it";
        if (root.SyntaxTree.GetText().Lines.Count != brokenRoot.SyntaxTree.GetText().Lines.Count) return "it changes the number of lines";
        var end = at.Span.End + brokenText.Length - text.Length;
        var twin = broken = brokenRoot.DescendantNodes().FirstOrDefault(n => IsBody(n) && n.SpanStart == at.SpanStart && n.Span.End == end
            && n.RawKind == at.RawKind && n.Parent.RawKind == at.Parent.RawKind);
        if (twin == null) return "it changes more than one member body";

        if (at.ContainsDirectives || twin.ContainsDirectives) return "its member body holds a # line";
        // A body with yield runs when it is read, one without runs at once; an async body with no await is a warning.
        foreach (var kind in new[] { SyntaxKind.YieldKeyword, SyntaxKind.AwaitKeyword })
            if (Holds(at, kind) != Holds(twin, kind)) return $"it adds or removes the only {SyntaxFacts.GetText(kind)} of its member";
        // On its own such a break may not build where warnings are errors; behind a switch the original still uses the name.
        var left = NoLongerUsed(root, brokenRoot);
        return left == null ? null : $"it leaves {left} unused";
    }

    static bool IsBody(SyntaxNode n) => n switch
    {
        BlockSyntax => n.Parent is BaseMethodDeclarationSyntax or AccessorDeclarationSyntax,
        ArrowExpressionClauseSyntax => n.Parent is BaseMethodDeclarationSyntax or AccessorDeclarationSyntax or PropertyDeclarationSyntax or IndexerDeclarationSyntax,
        _ => false,
    };

    // The keyword in the member's own code, not in a lambda or a local function written inside it.
    static bool Holds(SyntaxNode body, SyntaxKind keyword) => body
        .DescendantNodesAndTokens(n => n is not (AnonymousFunctionExpressionSyntax or LocalFunctionStatementSyntax)).Any(t => t.IsKind(keyword));

    // A field, event or primary-constructor parameter the file read, set or used otherwise before the break and does not any more.
    static string NoLongerUsed(CompilationUnitSyntax root, CompilationUnitSyntax broken)
    {
        var names = root.DescendantNodes().OfType<BaseFieldDeclarationSyntax>().SelectMany(f => f.Declaration.Variables.Select(v => v.Identifier.ValueText))
            .Concat(root.DescendantNodes().OfType<TypeDeclarationSyntax>().Where(t => t.ParameterList != null).SelectMany(t => t.ParameterList.Parameters.Select(p => p.Identifier.ValueText)))
            .ToHashSet();
        return Uses(root, names).Except(Uses(broken, names)).FirstOrDefault().Name;
    }

    // Each name with the ways the file uses it. 2026-12-22 (`!_flag` counted as setting _flag, and hid that its only assignment
    // was gone): "sets" and "reads" hold only what is certainly that; every other use is a way of its own, and losing it counts too.
    static HashSet<(string Name, string Way)> Uses(CompilationUnitSyntax root, HashSet<string> names)
    {
        var uses = new HashSet<(string, string)>();
        foreach (var id in root.DescendantNodes().OfType<IdentifierNameSyntax>().Where(i => names.Contains(i.Identifier.ValueText)))
        {
            SyntaxNode own = id.Parent is MemberAccessExpressionSyntax m && m.Name == id ? m : id, n = own;
            // Up to the whole place it names: a part of it, `_a.B` or `_a[0]`, may be what is set.
            while (n.Parent is MemberAccessExpressionSyntax p && p.Expression == n || n.Parent is ElementAccessExpressionSyntax or ParenthesizedExpressionSyntax) n = n.Parent;
            string[] ways = n.Parent switch
            {
                AssignmentExpressionSyntax a when a.Left == n => a.IsKind(SyntaxKind.SimpleAssignmentExpression) ? ["sets"] : ["sets", "changes"],
                PostfixUnaryExpressionSyntax u when u.IsKind(SyntaxKind.PostIncrementExpression) || u.IsKind(SyntaxKind.PostDecrementExpression) => ["sets", "changes"],
                PrefixUnaryExpressionSyntax u when u.IsKind(SyntaxKind.PreIncrementExpression) || u.IsKind(SyntaxKind.PreDecrementExpression) => ["sets", "changes"],
                ArgumentSyntax g when g.RefKindKeyword.IsKind(SyntaxKind.OutKeyword) => ["sets"],
                ArgumentSyntax g when g.RefKindKeyword.IsKind(SyntaxKind.RefKeyword) => ["sets", "changes"],
                ArgumentSyntax g when g.RefKindKeyword.RawKind != 0 || g.Parent is TupleExpressionSyntax => ["other"],
                ArgumentSyntax { Parent.Parent: InvocationExpressionSyntax { Expression: IdentifierNameSyntax { Identifier.ValueText: "nameof" } } } => ["other"],
                PrefixUnaryExpressionSyntax u when u.IsKind(SyntaxKind.AddressOfExpression) => ["other"],
                RefExpressionSyntax => ["other"],
                _ => ["reads"],
            };
            if (n != own && ways[0] == "sets") ways = ["other"];
            foreach (var way in ways) uses.Add((id.Identifier.ValueText, way));
        }
        return uses;
    }

    static int Line(SyntaxNode node, int position) => node.SyntaxTree.GetText().Lines.GetLineFromPosition(position).LineNumber + 1;

    static string Switch(SyntaxNode body, List<(int Id, SyntaxNode Body)> breaks, string helper, bool mark)
    {
        string Is(int id) => $"global::{helper}.Is({id})";
        // A broken body starts on the line the original one starts on.
        string Numbered(int id) => $"\n#line {(mark ? id * 100000 : 0) + Line(body, body is BlockSyntax ? body.SpanStart : body.GetFirstToken().Span.End)}\n";
        var none = $"!({string.Join(" || ", breaks.Select(b => Is(b.Id)))})";
        var last = breaks[^1].Id;

        string Code(SyntaxNode b) => b is ArrowExpressionClauseSyntax a ? $"{{ {(IsStatement(a) ? "" : "return ")}{Written(a)}; }}" : b.ToString();
        var code = $"{{ if ({none}) {Code(body)}" + string.Concat(breaks.Select(b => (b.Id == last ? " else" : $" else if ({Is(b.Id)})") + Numbered(b.Id) + Code(b.Body))) + " }";
        return body.Parent is PropertyDeclarationSyntax or IndexerDeclarationSyntax ? $"{{ get {code} }}" : code;
    }

    // The value after `=>`, with the line breaks before it: its code stays on its own lines.
    static string Written(ArrowExpressionClauseSyntax arrow) => arrow.SyntaxTree.GetText().ToString(TextSpan.FromBounds(arrow.ArrowToken.Span.End, arrow.Expression.Span.End));

    // Whether `=> x` stands for the statement `x;` and not for `return x;`. A wrong answer never compiles, so it is never silent.
    static bool IsStatement(ArrowExpressionClauseSyntax arrow)
    {
        if (arrow.Expression is ThrowExpressionSyntax) return true;
        var returned = arrow.Parent switch
        {
            MethodDeclarationSyntax m => m.ReturnType,
            OperatorDeclarationSyntax o => o.ReturnType,
            _ => null,
        };
        if (returned is PredefinedTypeSyntax p && p.Keyword.IsKind(SyntaxKind.VoidKeyword)) return true;
        if (arrow.Parent is MethodDeclarationSyntax method && method.Modifiers.Any(SyntaxKind.AsyncKeyword))
            return (returned is QualifiedNameSyntax q ? q.Right : returned) is IdentifierNameSyntax { Identifier.ValueText: "Task" or "ValueTask" };
        return arrow.Parent is ConstructorDeclarationSyntax or DestructorDeclarationSyntax || arrow.Parent is AccessorDeclarationSyntax a && !a.IsKind(SyntaxKind.GetAccessorDeclaration);
    }
}

// Takes the output folders of one build to other copies of the same tree. Input: { move: { from, key, slot, folders, to: [{ root,
// slot }] } }, where a copy's folder is …/<key>/<slot>. Output: { files, why }: how many files each copy got, or why none counts;
// { source } names a file of the output that holds C# source. It holds every break at once, as no build of one break does, so
// a test that reads it cannot be judged on the one build.
//
// A compiled file names the folder it was built in: the path of its debug file, [CallerFilePath], paths in attributes and in
// JSON. A run that used such a path would read the first copy. The copies' folders differ only in <slot>, a name of the same
// length, so each mention is turned into the copy's own folder in place. A mention in any other shape, or a file that can
// hide one (an archive, a debug file inside a dll), stops the whole move.
static class Output
{
    public static JsonObject Move(JsonNode move)
    {
        string from = (string)move["from"], key = (string)move["key"], slot = (string)move["slot"];
        var to = move["to"].AsArray().Select(t => (Root: (string)t["root"], Slot: Encoding.ASCII.GetBytes((string)t["slot"]))).ToList();
        var folders = move["folders"].AsArray().Select(f => (string)f).ToList();
        List<FileInfo> Under(string root)
        {
            var all = folders.Select(f => new DirectoryInfo(Path.Combine(root, f))).Where(d => d.Exists).SelectMany(d => d.EnumerateFileSystemInfos("*", SearchOption.AllDirectories).Prepend(d)).ToList();
            if (all.Any(i => i.LinkTarget != null)) throw new IOException("the output holds a link");
            return all.OfType<FileInfo>().ToList();
        }
        string source = "", odd = "";
        try
        {
            var taken = new ConcurrentDictionary<string, (byte[] Hash, List<(int At, int Step)> Places)>();
            Parallel.ForEach(Under(from), file =>
            {
                var name = Path.GetRelativePath(from, file.FullName);
                var bytes = File.ReadAllBytes(file.FullName);
                if (name.EndsWith(".cs", StringComparison.OrdinalIgnoreCase) || new[] { Encoding.UTF8, Encoding.Unicode }.Any(c => bytes.AsSpan().IndexOf(c.GetBytes("global::SanadBreak_")) >= 0))
                {
                    source = name;
                    return;
                }
                var places = Places(bytes, key, slot);
                if (places == null) { odd = name; return; }
                taken[name] = (SHA256.HashData(bytes), places);
                foreach (var copy in to)
                {
                    var target = Path.Combine(copy.Root, name);
                    Directory.CreateDirectory(Path.GetDirectoryName(target));
                    File.Copy(file.FullName, target);
                    if (places.Count > 0) { Put(bytes, places, copy.Slot); File.WriteAllBytes(target, bytes); }
                    // Never the time of the build it came from: a later build in this copy must not take it for its own.
                    File.SetLastWriteTimeUtc(target, DateTime.UtcNow);
                }
            });
            if (source != "") throw new IOException($"{source} holds C# source");
            if (odd != "") throw new IOException($"{odd} may name the first copy's folder in a way that cannot be changed");
            // Read back from the disk: with the folder names turned back, every file is the first copy's, and there is no other.
            foreach (var copy in to)
            {
                var there = Under(copy.Root);
                if (there.Count != taken.Count) throw new IOException("a copy does not hold the same files");
                Parallel.ForEach(there, file =>
                {
                    var bytes = File.ReadAllBytes(file.FullName);
                    var known = taken.TryGetValue(Path.GetRelativePath(copy.Root, file.FullName), out var first);
                    if (known) Put(bytes, first.Places, Encoding.ASCII.GetBytes(slot));
                    if (!known || !SHA256.HashData(bytes).AsSpan().SequenceEqual(first.Hash)) throw new IOException($"{file.Name} is not the first copy's file");
                });
            }
            return new JsonObject { ["files"] = taken.Count, ["why"] = "" };
        }
        catch (Exception e) { return new JsonObject { ["files"] = 0, ["why"] = (e as AggregateException)?.InnerExceptions[0].Message ?? e.Message, ["source"] = source }; }
    }

    static void Put(byte[] bytes, List<(int At, int Step)> places, byte[] slot)
    {
        foreach (var (at, step) in places) for (var i = 0; i < slot.Length; i++) bytes[at + i * step] = slot[i];
    }

    // Where <slot> stands in the file as part of the first copy's folder, in UTF-8 (step 1) and UTF-16 (step 2). Null: not certain.
    static List<(int At, int Step)> Places(byte[] bytes, string key, string slot)
    {
        var places = new List<(int, int)>();
        var keyBlobs = new HashSet<int>();
        ReadOnlySpan<byte> all = bytes;
        if (all.StartsWith(new byte[] { 0x1f, 0x8b }) || all.StartsWith("PK\u0003\u0004"u8)) return null;
        if (all.StartsWith("BSJB"u8) && !InDebugFile(bytes, key, slot, places, keyBlobs)) return null;
        if (all.StartsWith("MZ"u8) && HidesDebugFile(bytes, key)) return null;
        foreach (var step in new[] { 1, 2 })
        {
            var coding = step == 1 ? Encoding.ASCII : Encoding.Unicode;
            var upper = key.ToUpperInvariant();
            if (upper != key && all.IndexOf(coding.GetBytes(upper)) >= 0) return null;
            var find = coding.GetBytes(key);
            char At(int i) => i + step <= bytes.Length && (step == 1 || bytes[i + 1] == 0) ? (char)bytes[i] : '\0';
            for (int hit = all.IndexOf(find), next; hit >= 0; hit = (next = bytes.AsSpan(hit + 1).IndexOf(find)) < 0 ? -1 : hit + 1 + next)
            {
                if (keyBlobs.Contains(hit)) continue;
                var i = hit + find.Length;
                var start = i;
                while (At(i) is '\\' or '/') i += step;
                if (i == start) return null;
                for (var c = 0; c < slot.Length; c++) if (At(i + c * step) != slot[c]) return null;
                var after = At(i + slot.Length * step);
                if (char.IsAsciiLetterOrDigit(after) || after is '.' or '_' or '-') return null;
                places.Add((i, step));
            }
        }
        // 2026-12-23 (a clean mention in a file of any kind was changed in place): only a program, a debug file and plain text
        // are changed. Another kind may keep a sum or a length of its own beside the mention.
        return places.Count == 0 || all.StartsWith("MZ"u8) || all.StartsWith("BSJB"u8) || IsText(bytes) ? places : null;
    }

    // UTF-16 with its mark at the start, or UTF-8 without a zero byte.
    static bool IsText(byte[] bytes)
    {
        if (bytes.AsSpan().StartsWith(new byte[] { 0xff, 0xfe })) return true;
        try { return Array.IndexOf(bytes, (byte)0) < 0 && new UTF8Encoding(false, true).GetCharCount(bytes) > 0; }
        catch (DecoderFallbackException) { return false; }
    }

    // A portable debug file keeps a source path as a list of its parts, and one stored part serves every path that has it.
    // The part <slot> may be changed only when nothing but the first copy's folder uses it. False: something else does.
    static bool InDebugFile(byte[] bytes, string key, string slot, List<(int, int)> places, HashSet<int> keyBlobs)
    {
        using var provider = MetadataReaderProvider.FromPortablePdbImage(ImmutableArray.Create(bytes));
        var reader = provider.GetMetadataReader();
        HashSet<int> mine = new(), others = new();
        int heap = reader.GetHeapMetadataOffset(HeapIndex.Blob);
        void Other(BlobHandle blob) => others.Add(MetadataTokens.GetHeapOffset(blob));
        foreach (var document in reader.Documents.Select(reader.GetDocument))
        {
            Other(document.Hash);
            var parts = Parts(reader, document);
            var at = parts.FindIndex(p => p.Text == key);
            if (at >= 0 && (at + 1 == parts.Count || parts[at + 1].Text != slot)) return false;
            for (var i = 0; i < parts.Count; i++) (at >= 0 && i == at + 1 ? mine : others).Add(parts[i].Blob);
            if (at >= 0) keyBlobs.Add(heap + parts[at].Blob + 1);
        }
        foreach (var h in reader.MethodDebugInformation) Other(reader.GetMethodDebugInformation(h).SequencePointsBlob);
        foreach (var h in reader.ImportScopes) Other(reader.GetImportScope(h).ImportsBlob);
        foreach (var h in reader.LocalConstants) Other(reader.GetLocalConstant(h).Signature);
        foreach (var h in reader.CustomDebugInformation) Other(reader.GetCustomDebugInformation(h).Value);
        // One byte of length stands before the text of a part this short.
        places.AddRange(mine.Select(blob => (heap + blob + 1, 1)));
        return !mine.Overlaps(others);
    }

    static List<(int Blob, string Text)> Parts(MetadataReader reader, Document document)
    {
        var parts = new List<(int, string)>();
        var name = reader.GetBlobReader((BlobHandle)document.Name);
        for (name.ReadByte(); name.RemainingBytes > 0;)
        {
            var blob = name.ReadCompressedInteger();
            parts.Add((blob, Encoding.UTF8.GetString(reader.GetBlobBytes(MetadataTokens.BlobHandle(blob)))));
        }
        return parts;
    }

    // A debug file packed into the dll itself, with a path of the copies in it.
    static bool HidesDebugFile(byte[] bytes, string key)
    {
        using var file = new PEReader(ImmutableArray.Create(bytes));
        try { if (!file.HasMetadata) return false; } catch (BadImageFormatException) { return false; }
        foreach (var entry in file.ReadDebugDirectory().Where(e => e.Type == DebugDirectoryEntryType.EmbeddedPortablePdb))
        {
            using var provider = file.ReadEmbeddedPortablePdbDebugDirectoryData(entry);
            var reader = provider.GetMetadataReader();
            if (reader.Documents.Any(d => Parts(reader, reader.GetDocument(d)).Any(p => p.Text == key))) return true;
        }
        return false;
    }
}
