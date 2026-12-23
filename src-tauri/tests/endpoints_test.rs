use std::fs;

use work_noti::{code_search::list_names, endpoints::Endpoint};

fn endpoints(name: &str, files: &[(&str, &str)]) -> Vec<Endpoint> {
    let folder =
        std::env::temp_dir().join(format!("carson-endpoints-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).unwrap();
    for (path, text) in files {
        fs::write(folder.join(path), text).unwrap();
    }
    let found = list_names(&folder).unwrap().endpoints;
    fs::remove_dir_all(&folder).unwrap();
    found
}

fn shown(endpoints: &[Endpoint]) -> Vec<String> {
    endpoints
        .iter()
        .map(|item| format!("{} {} {}:{}", item.method, item.url, item.name, item.line))
        .collect()
}

#[test]
fn joins_the_paths_of_class_and_method() {
    let found = endpoints(
        "java",
        &[(
            "OrderController.java",
            r#"package a;
@RestController
@RequestMapping({"/v1/orders", "/internal/orders/"})
@Tag(name = "class Orders { (")
public class OrderController {
    private static final char OPEN = '{';
    // @GetMapping("/gone")
    /* @PostMapping("/gone") */
    @Operation(summary = "Huỷ đơn (http://x)")
    @PostMapping(
        value = "/{orderId}/cancel",
        produces = MediaType.APPLICATION_JSON_VALUE
    )
    @ResponseStatus(HttpStatus.OK)
    public ResponseEntity<Map<String, Order>> cancel(@PathVariable("orderId") Long id) {
        run(() -> { service.cancel(id); });
        return ok(Order.class);
    }

    @GetMapping
    List<Order> list() { return null; }

    @RequestMapping(path = "{id:[0-9]{1,3}}", method = {RequestMethod.GET, RequestMethod.HEAD})
    Order one(@PathVariable int id) { return null; }

    static class Request { String name; }

    @RequestMapping("any") void any() {}
}

@RestController
class Plain {
    @org.springframework.web.bind.annotation.DeleteMapping("/plain") void remove() {}
}
"#,
        )],
    );
    assert_eq!(
        shown(&found),
        [
            "POST /v1/orders/{orderId}/cancel cancel:15",
            "POST /internal/orders/{orderId}/cancel cancel:15",
            "GET /v1/orders list:21",
            "GET /internal/orders list:21",
            "GET,HEAD /v1/orders/{id:[0-9]{1,3}} one:24",
            "GET,HEAD /internal/orders/{id:[0-9]{1,3}} one:24",
            "ANY /v1/orders/any any:28",
            "ANY /internal/orders/any any:28",
            "DELETE /plain remove:33",
        ]
    );
    assert!(
        found
            .iter()
            .all(|item| item.path == "OrderController.java" && !item.client)
    );
}

#[test]
fn follows_constants() {
    let found = endpoints(
        "constants",
        &[
            (
                "Paths.java",
                "class Paths {\n  static final String ROOT = \"/api\";\n  static final String SHOPS = ROOT + \"/shops\";\n  static final String LOOP = LOOP + \"x\";\n}\n",
            ),
            (
                "Other.java",
                "class Other {\n  static final String ROOT = \"/other\";\n}\n",
            ),
            (
                "ShopController.java",
                "@RequestMapping(Paths.SHOPS)\nclass ShopController {\n  private static final String LIST = \"/list\";\n  @GetMapping(LIST + \"/{id}\")\n  void a() {}\n  @GetMapping(Missing.PATH)\n  void b() {}\n}\n",
            ),
        ],
    );
    assert_eq!(
        shown(&found),
        [
            "GET /api/shops/list/{id} a:5",
            "GET /api/shops/{Missing.PATH} b:7"
        ]
    );
}

#[test]
fn reads_kotlin_and_marks_feign_clients() {
    let found = endpoints(
        "kotlin",
        &[
            (
                "A.kt",
                "@RequestMapping(\"/k\")\nclass A(private val b: B) {\n  val log = LoggerFactory.getLogger(A::class.java)\n  @GetMapping(\"/x\", \"/y\")\n  fun both(): List<Int> = listOf(1)\n  @PutMapping(value = [\"/z\"])\n  suspend fun z(@RequestBody body: Z) {}\n}\n",
            ),
            (
                "B.java",
                "@FeignClient(name = \"b\", url = \"${b.url}\", path = \"/remote\")\npublic interface B {\n  @GetMapping(\"/{id}\")\n  Order get(@PathVariable Long id);\n}\n",
            ),
        ],
    );
    assert_eq!(
        shown(&found),
        [
            "GET /k/x both:5",
            "GET /k/y both:5",
            "PUT /k/z z:7",
            "GET /remote/{id} get:4"
        ]
    );
    assert_eq!(
        found.iter().map(|item| item.client).collect::<Vec<_>>(),
        [false, false, false, true]
    );
}
