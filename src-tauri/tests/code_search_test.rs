use std::{fs, path::PathBuf, process::Command};

use work_noti::code_search::{
    Hit, SymbolQuery, SymbolResult, TextQuery, find_symbol, list_names, list_paths, search_symbols,
    search_text,
};

const API: &str = "src/main/java/com/carson/order/OrderService.java";
const IMPL: &str = "src/main/java/com/carson/order/impl/OrderServiceImpl.java";
const CONTROLLER: &str = "src/main/java/com/carson/web/OrderController.java";
const OTHER: &str = "src/main/java/com/carson/legacy/OrderService.java";

struct Project(PathBuf);

impl Project {
    fn new(name: &str, files: &[(&str, &str)]) -> Self {
        let path =
            std::env::temp_dir().join(format!("carson-search-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        let project = Self(path);
        for (path, text) in files {
            project.write(path, text);
        }
        let init = Command::new("git")
            .args(["init", "-q"])
            .current_dir(&project.0)
            .status();
        assert!(init.unwrap().success());
        project
    }

    fn write(&self, path: &str, text: &str) {
        let path = self.0.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn java() -> Self {
        Self::new(
            &format!("java-{:?}", std::thread::current().id()),
            &[
                (
                    API,
                    "package com.carson.order;\n\n/** The class OrderService is an interface. */\npublic interface OrderService {\n    Order create(String name);\n}\n",
                ),
                (
                    IMPL,
                    "package com.carson.order.impl;\n\nimport com.carson.order.OrderService;\n\n@Service\npublic class OrderServiceImpl\n        implements OrderService {\n    private final Clock clock;\n\n    @Override\n    public Order create(String name) {\n        return save(new Order(name));\n    }\n\n    private Order save(Order order) {\n        return order;\n    }\n}\n",
                ),
                (
                    CONTROLLER,
                    "package com.carson.web;\n\nimport com.carson.order.OrderService;\nimport java.util.List;\n\npublic class OrderController extends Base<OrderService> {\n    private final OrderService orderService;\n\n    public Order post(String tên) {\n        Order order = orderService.create(tên);\n        return order;\n    }\n}\n",
                ),
                (
                    OTHER,
                    "package com.carson.legacy;\n\npublic class OrderService {\n    public void create(int id) {\n    }\n}\n",
                ),
                (
                    "src/main/java/com/carson/order/Order.java",
                    "package com.carson.order;\n\npublic record Order(String name) {}\n",
                ),
                ("README.md", "The class OrderService creates orders.\n"),
            ],
        )
    }

    fn find(&self, path: &str, line: usize, name: &str, qualifier: Option<&str>) -> SymbolResult {
        let query = SymbolQuery {
            name: name.to_owned(),
            path: path.to_owned(),
            line,
            qualifier: qualifier.map(str::to_owned),
        };
        find_symbol(&self.0, &query).unwrap()
    }
}

impl Drop for Project {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn places(hits: &[Hit]) -> Vec<(&str, usize)> {
    hits.iter()
        .map(|hit| (hit.path.as_str(), hit.line))
        .collect()
}

fn text_query(text: &str) -> TextQuery {
    TextQuery {
        text: text.to_owned(),
        case_sensitive: false,
        words: false,
        regex: false,
        files: String::new(),
    }
}

#[test]
fn finds_the_imported_class_its_implementations_and_usages() {
    let project = Project::java();
    let result = project.find(CONTROLLER, 7, "OrderService", None);

    assert!(result.certain);
    assert_eq!(places(&result.definitions), [(API, 4), (OTHER, 3)]);
    // A type argument (`Base<OrderService>`) is a usage, not an implementation.
    assert_eq!(places(&result.implementations), [(IMPL, 7)]);
    assert_eq!(
        places(&result.usages),
        [("README.md", 1), (API, 3), (CONTROLLER, 6), (CONTROLLER, 7)]
    );
    assert_eq!(result.total, 4);
}

#[test]
fn follows_a_method_through_the_type_of_its_object() {
    let project = Project::java();
    let result = project.find(CONTROLLER, 10, "create", Some("orderService"));
    assert!(result.certain);
    assert_eq!(places(&result.definitions), [(API, 5), (OTHER, 4)]);
    assert_eq!(places(&result.implementations), [(IMPL, 11)]);
    assert_eq!(places(&result.usages), [(CONTROLLER, 10)]);
    assert_eq!(result.usages[0].column, 36);

    // The editor asks the same at the declaration in the interface.
    let declared = project.find(API, 5, "create", None);
    assert_eq!(places(&declared.implementations), [(IMPL, 11)]);
    assert_eq!(declared.total, 1);

    let inside = project.find(IMPL, 12, "save", None);
    assert!(inside.certain);
    assert_eq!(places(&inside.definitions), [(IMPL, 15)]);
    // A class of the same package needs no import; a local variable stays in its file.
    let record = project.find(API, 5, "Order", None);
    assert!(record.certain);
    assert_eq!(
        record.definitions[0].path,
        "src/main/java/com/carson/order/Order.java"
    );
    let local = project.find(CONTROLLER, 11, "order", None);
    assert_eq!(places(&local.definitions), [(CONTROLLER, 10)]);
}

/// Getters of Lombok are in no file; another class with such a method is not meant.
#[test]
fn goes_to_the_field_of_a_generated_getter() {
    let project = Project::new(
        "lombok",
        &[
            (
                "a/Member.java",
                "package a;\n\n@Getter\npublic class Member {\n    private String nickName;\n}\n",
            ),
            (
                "b/Other.java",
                "package b;\n\npublic class Other {\n    public String getNickName() {\n        return null;\n    }\n    public int getAge() {\n        return 1;\n    }\n}\n",
            ),
            (
                "c/Use.java",
                "package c;\n\nimport a.Member;\n\nclass Use {\n    void run(Member member) {\n        member.getNickName();\n        member.getAge();\n    }\n}\n",
            ),
        ],
    );
    let getter = project.find("c/Use.java", 7, "getNickName", Some("member"));
    assert!(getter.certain);
    assert_eq!(
        places(&getter.definitions),
        [("a/Member.java", 5), ("b/Other.java", 4)]
    );
    let unknown = project.find("c/Use.java", 8, "getAge", Some("member"));
    assert!(!unknown.certain);
    assert_eq!(places(&unknown.definitions), [("b/Other.java", 7)]);
}

/// `@FieldDefaults` makes fields private, and other methods can have another variable of the same name.
#[test]
fn goes_to_a_field_without_a_modifier_through_the_closest_variable() {
    let project = Project::new(
        "closest",
        &[
            (
                "a/StatusDto.java",
                "package a;\n\n@Getter\npublic class StatusDto {\n    Long seq;\n    Status status;\n}\n",
            ),
            (
                "a/OtherDto.java",
                "package a;\n\n@Getter\npublic class OtherDto {\n    Status status;\n}\n",
            ),
            (
                "a/Use.java",
                "package a;\n\nclass Use {\n    void one(OtherDto dto) {\n        dto.getStatus();\n    }\n    void two(StatusDto dto) {\n        dto.getStatus();\n        find().getStatus();\n    }\n    void three() {\n        OtherDto dto = StatusDto.other();\n        dto.getStatus();\n    }\n    Status getStatus() {\n        return null;\n    }\n}\n",
            ),
        ],
    );
    for (line, path, field) in [
        (5, "a/OtherDto.java", 5),
        (8, "a/StatusDto.java", 6),
        (13, "a/OtherDto.java", 5),
    ] {
        let getter = project.find("a/Use.java", line, "getStatus", Some("dto"));
        assert!(getter.certain, "{line}");
        assert_eq!(places(&getter.definitions)[0], (path, field), "{line}");
    }
    project.write(
        "b/More.java",
        "class More {\n    Status getStatus() {}\n}\n",
    );
    // Nobody knows what is before this dot, so it is not the method of the class itself.
    assert!(!project.find("a/Use.java", 9, "getStatus", Some("")).certain);
}

#[test]
fn understands_typescript_kotlin_rust_and_python() {
    let project = Project::new(
        "languages",
        &[
            (
                "web/api.ts",
                "export interface Api {\n  load(path: string): Promise<void>;\n}\nexport const limit = 5;\nexport function start(): void {}\n",
            ),
            ("web/other.ts", "export function start(): void {}\n"),
            (
                "web/main.ts",
                "import {\n  type Api,\n  start,\n} from \"./api\";\n\nclass Fake implements Api {\n  load(path: string) {\n    start();\n  }\n}\ndescribe(\"x\", () => {\n});\n",
            ),
            (
                "app/Repo.kt",
                "interface Repo\nclass SqlRepo(val db: Db) : Repo {\n    fun find(id: Int) = db.get(id)\n}\n",
            ),
            (
                "lib/a.rs",
                "pub trait Store {}\nimpl<T> Store for Disk<T> {}\npub(crate) fn open() {}\n",
            ),
            (
                "tool/a.py",
                "class Base:\n    pass\nclass Child(Base):\n    def run(self):\n        pass\n",
            ),
        ],
    );
    let start = project.find("web/main.ts", 8, "start", None);
    assert!(start.certain);
    assert_eq!(
        places(&start.definitions),
        [("web/api.ts", 5), ("web/other.ts", 1)]
    );
    assert_eq!(
        places(&project.find("web/main.ts", 6, "Api", None).implementations),
        [("web/main.ts", 6)]
    );
    assert_eq!(
        places(&project.find("web/api.ts", 2, "load", None).implementations).len(),
        0
    );
    assert_eq!(
        places(&project.find("app/Repo.kt", 2, "Repo", None).implementations),
        [("app/Repo.kt", 2)]
    );
    assert_eq!(
        places(&project.find("lib/a.rs", 2, "Store", None).implementations),
        [("lib/a.rs", 2)]
    );
    assert_eq!(
        places(&project.find("tool/a.py", 3, "Base", None).implementations),
        [("tool/a.py", 3)]
    );
    for (path, line, name) in [
        ("app/Repo.kt", 3, "find"),
        ("lib/a.rs", 3, "open"),
        ("tool/a.py", 4, "run"),
    ] {
        assert_eq!(
            places(&project.find("web/api.ts", 1, name, None).definitions),
            [(path, line)],
            "{name}"
        );
    }
    assert!(
        project
            .find("web/main.ts", 11, "describe", None)
            .definitions
            .is_empty()
    );
}

#[test]
fn searches_text_with_the_usual_options() {
    let project = Project::java();
    project.write("new.txt", "Đường phố ORDER order\norders\n");
    project.write(".gitignore", "build/\n");
    project.write("build/out.txt", "order");
    let count = |query: TextQuery| search_text(&project.0, &query).unwrap().hits.len();

    assert_eq!(count(text_query("đường")), 1);
    let only = |files: &str| TextQuery {
        files: files.to_owned(),
        ..text_query("order")
    };
    assert_eq!(count(only("*.txt")), 2);
    assert_eq!(
        count(TextQuery {
            words: true,
            ..only("*.txt")
        }),
        1
    );
    assert_eq!(
        count(TextQuery {
            case_sensitive: true,
            ..text_query("ORDER")
        }),
        1
    );
    assert_eq!(count(only("*.txt, *.md, !new.txt")), 1);
    assert_eq!(
        count(TextQuery {
            regex: true,
            ..text_query(r"class \w+Impl\b")
        }),
        1
    );
    assert_eq!(count(text_query("no such text")), 0);
    assert_eq!(count(text_query("--files")), 0);
    let error = search_text(
        &project.0,
        &TextQuery {
            regex: true,
            ..text_query("(")
        },
    )
    .unwrap_err();
    assert!(!error.is_empty());

    let column = search_text(
        &project.0,
        &TextQuery {
            case_sensitive: true,
            ..text_query("phố")
        },
    )
    .unwrap();
    assert_eq!(
        (column.hits[0].column, column.hits[0].text.as_str()),
        (7, "Đường phố ORDER order")
    );
    project.write("many.txt", &"needle\n".repeat(1500));
    let many = search_text(&project.0, &text_query("needle")).unwrap();
    assert!(many.more && many.hits.len() == 1000);
    project.write(
        "long.txt",
        &format!("{}haystack{}", "é".repeat(5000), "x".repeat(5000)),
    );
    let long = &search_text(&project.0, &text_query("haystack"))
        .unwrap()
        .hits[0];
    assert!(
        long.column == 5001 && long.text.contains("haystack") && long.text.chars().count() <= 300
    );
}

#[test]
fn lists_names_for_the_search_by_name() {
    let project = Project::java();
    let names = list_names(&project.0).unwrap();
    assert_eq!(names.files.len(), 6);
    let types: Vec<_> = names.types.iter().map(|item| item.name.as_str()).collect();
    assert_eq!(
        types,
        [
            "OrderService",
            "Order",
            "OrderService",
            "OrderServiceImpl",
            "OrderController"
        ]
    );

    let symbols = search_symbols(&project.0, "CREAT").unwrap();
    assert_eq!(symbols.len(), 3);
    assert!(symbols.iter().all(|symbol| symbol.name == "create"));
    assert_eq!(search_symbols(&project.0, "clock").unwrap()[0].path, IMPL);
}

#[test]
fn lists_files_and_folders_for_the_search_in_files() {
    let project = Project::new(
        "paths",
        &[
            (".gitignore", "dist/\n.env\n"),
            (".env", "A=1\n"),
            ("dist/deep/out.js", "1\n"),
            ("apps/api/src/tệp.ts", "1\n"),
            ("apps/web/a.ts", ""),
        ],
    );
    assert_eq!(
        list_paths(&project.0).unwrap().paths,
        [
            "apps/",
            "apps/api/",
            "apps/api/src/",
            "apps/web/",
            "dist/",
            ".env",
            ".gitignore",
            "apps/api/src/tệp.ts",
            "apps/web/a.ts",
        ]
    );
    // Only what the tree shows for a project further down.
    assert_eq!(
        list_paths(&project.0.join("apps/api")).unwrap().paths,
        ["apps/api/src/", "apps/api/src/tệp.ts"]
    );
}

#[test]
fn lists_submodules_and_links_to_folders_as_folders() {
    let project = Project::new("submodule", &[("a.ts", "1\n")]);
    fs::create_dir_all(project.0.join("vendor/lib")).unwrap();
    let added = Command::new("git")
        .args(["update-index", "--add", "--cacheinfo"])
        .arg(format!("160000,{},vendor/lib", "1".repeat(40)))
        .current_dir(&project.0)
        .status();
    assert!(added.unwrap().success());
    std::os::unix::fs::symlink("vendor", project.0.join("link")).unwrap();
    std::os::unix::fs::symlink("a.ts", project.0.join("b.ts")).unwrap();

    assert_eq!(
        list_paths(&project.0).unwrap().paths,
        ["link/", "vendor/", "vendor/lib/", "a.ts", "b.ts"]
    );
}

#[test]
fn tells_how_many_paths_there_are_when_not_all_are_listed() {
    let project = Project::new("many", &[]);
    fs::create_dir(project.0.join("a")).unwrap();
    for index in 0..50_010 {
        fs::write(project.0.join(format!("a/{index}")), "").unwrap();
    }
    let found = list_paths(&project.0).unwrap();
    assert_eq!((found.paths.len(), found.total), (50_000, 50_011));
}

#[test]
fn says_why_git_cannot_list_the_files() {
    let project = Project::new("broken", &[("a.ts", "1\n")]);
    fs::write(project.0.join(".git/index"), "no index").unwrap();
    let error = list_paths(&project.0).unwrap_err();
    assert!(error.contains("index"), "{error}");
}

#[test]
fn works_in_a_folder_without_git() {
    let folder = std::env::temp_dir().join(format!("carson-search-plain-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).unwrap();
    fs::write(folder.join("Lớp.java"), "public class Lop {}\n").unwrap();

    let hits = search_text(&folder, &text_query("lop")).unwrap().hits;
    let names = list_names(&folder).unwrap();

    assert_eq!(places(&hits), [("Lớp.java", 1)]);
    assert_eq!((names.files.len(), names.types.len()), (1, 1));
    assert_eq!(list_paths(&folder).unwrap().paths, names.files);
    fs::remove_dir_all(&folder).unwrap();
}
