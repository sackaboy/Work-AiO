//! Requests made from code, sending them, and keeping them.

use std::{
    fs,
    io::{Read, Write},
    net::TcpListener,
    path::PathBuf,
    sync::Arc,
    thread,
    time::Duration,
};

use serde_json::{Value, json};
use work_noti::{
    curl::{
        self, CurlRequest, Prepared,
        history::SentInput,
        samples::Sample,
        send::{Outgoing, Requests},
        store::{FolderInput, ImportFolder, SavedRequest},
    },
    repository::Repository,
};

struct Project(PathBuf);

impl Project {
    fn new(name: &str, files: &[(&str, &str)]) -> Self {
        let folder =
            std::env::temp_dir().join(format!("carson-curl-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        for (path, text) in files {
            let file = folder.join(path);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, text).unwrap();
        }
        Self(folder)
    }

    /// Runs the endpoint whose method in the code has this name.
    fn run(&self, path: &str, name: &str) -> Prepared {
        self.run_with(path, name, &[])
    }

    fn run_with(&self, path: &str, name: &str, samples: &[Sample]) -> Prepared {
        let source = fs::read_to_string(self.0.join(path)).unwrap();
        curl::run_points(&self.0, path, &source)
            .iter()
            .map(|point| curl::prepare(&self.0, path, &source, point.line, 0, samples).unwrap())
            .find(|prepared| prepared.name == name)
            .unwrap_or_else(|| panic!("no {name}"))
    }
}

impl Drop for Project {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn body(prepared: &Prepared) -> Value {
    serde_json::from_str(&prepared.request.body)
        .unwrap_or_else(|error| panic!("{error}: {}", prepared.request.body))
}

fn fields(fields: &[curl::Field]) -> Vec<String> {
    fields
        .iter()
        .map(|field| {
            let mark = if field.enabled { "+" } else { "-" };
            format!("{mark}{}={}", field.name, field.value)
        })
        .collect()
}

fn environments(prepared: &Prepared) -> Vec<String> {
    let all = prepared.request.environments.iter();
    all.map(|item| format!("{} {}", item.name, item.url))
        .collect()
}

const CONTROLLER: &str = r#"package com.shop.api;

import com.shop.api.dto.*;
import java.util.List;

@RestController
@RequestMapping("/v1/orders")
public class OrderController {
    @Operation(summary = "x")
    @PostMapping(
        value = {"/{shopId:[0-9]{1,3}}/create", "/new"}
    )
    public ApiResult<Long> create(
        @PathVariable("shopId") Long shopId,
        @RequestParam(value = "dry_run", defaultValue = "false") boolean dryRun,
        @RequestParam List<Long> ids,
        @RequestParam(required = false) String memo,
        @RequestHeader("x-lang") String lang,
        @LoginUser User user,
        @Valid @RequestBody CreateOrder<Gift> request // the order
    ) { return null; }

    @GetMapping
    public List<Order> list(OrderFilter filter, HttpServletRequest raw, Status status) { return null; }

    @RequestMapping("/any")
    public void any(@RequestBody List<String> names) {}
}
"#;

fn shop(name: &str) -> Project {
    Project::new(
        name,
        &[
            (
                "src/main/java/com/shop/api/OrderController.java",
                CONTROLLER,
            ),
            (
                "src/main/java/com/shop/api/dto/CreateOrder.java",
                r#"package com.shop.api.dto;

import com.fasterxml.jackson.annotation.*;
import com.library.Money;
import com.shop.common.Base;
import lombok.Data;

/** An order { with ; signs. */
@Data
@JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy.class)
@JsonIgnoreProperties({"internalNote"})
public class CreateOrder<T extends Object> extends Base<String> implements Serializable {
    private static final long serialVersionUID = 1L;
    private static final Map<String, Integer> CACHE = new HashMap<>() {{ put("a;", 1); }};
    @NotBlank(message = "needs, a (name)") private String orderName;
    @JsonProperty("QTY") private int quantity;
    private boolean isGift;
    private Boolean isPaid = Boolean.FALSE;
    private String xLang;
    private int width, heightMax = 2;
    private List<@Valid Item> items = new ArrayList<>();
    private Map<Status, List<Item>> byStatus;
    private T payload;
    private Status status;
    private Item[] itemArray;
    private Money price;
    private CreateOrder<T> parentOrder;
    private List<CreateOrder<T>> children;
    @JsonFormat(pattern = "yyyy-MM-dd HH:mm:ss") private LocalDateTime orderedAt;
    private LocalDate day;
    @Schema(description = "Mã, (x)", example = "SALE\"10") private String coupon;
    @Schema(example = "12.5") private BigDecimal rate;
    @JsonIgnore private String secret;
    @JsonProperty(access = JsonProperty.Access.READ_ONLY) private Long id;
    private String internalNote;
    private transient String cached;

    public CreateOrder() { this.quantity = 1; }
    public String getOrderName() { return orderName; }

    public record Item(@JsonProperty("sku_code") String sku, long unitPrice, Inner inner) {
        static final int MAX = 3;
        public Item { if (unitPrice < 0) throw new IllegalArgumentException("x"); }
    }
    static class Inner { private Optional<Double> weight; }
}
"#,
            ),
            (
                "src/main/java/com/shop/common/Base.java",
                "package com.shop.common;\n@Getter\npublic abstract class Base<K> {\n  protected K traceKey;\n}\n",
            ),
            (
                "src/main/java/com/shop/api/dto/Gift.java",
                "package com.shop.api.dto;\npublic class Gift { private String cardText; }\n",
            ),
            (
                "src/main/java/com/shop/api/dto/Status.java",
                "package com.shop.api.dto;\npublic enum Status {\n  @JsonProperty(\"new\") NEW(\"a, b\"), DONE(\"b\");\n  private final String label;\n}\n",
            ),
            (
                "src/main/java/com/shop/api/dto/OrderFilter.java",
                "package com.shop.api.dto;\n@Data public class OrderFilter { @NotNull private Integer pageNo; private String keyWord; }\n",
            ),
            // The same name as one of the library, which is the one that is imported.
            (
                "src/main/java/com/shop/other/Money.java",
                "package com.shop.other;\npublic class Money { int wrong; }\n",
            ),
        ],
    )
}

#[test]
fn makes_the_request_of_a_controller() {
    let project = shop("controller");
    let path = "src/main/java/com/shop/api/OrderController.java";
    let points = curl::run_points(&project.0, path, CONTROLLER);
    let shown: Vec<_> = points
        .iter()
        .map(|point| (point.line, point.method.as_str(), point.urls.join(" ")))
        .collect();
    assert_eq!(
        shown,
        [
            (
                10,
                "POST",
                "/v1/orders/{shopId}/create /v1/orders/new".to_owned()
            ),
            (23, "GET", "/v1/orders".to_owned()),
            (26, "ANY", "/v1/orders/any".to_owned()),
        ]
    );

    let create = project.run(path, "create");
    let request = &create.request;
    assert_eq!(request.method, "POST");
    assert_eq!(
        request.url,
        "http://localhost:8080/v1/orders/{shopId}/create"
    );
    assert_eq!(
        fields(&request.params),
        ["-dry_run=false", "+ids=", "-memo="]
    );
    assert_eq!(
        fields(&request.headers),
        ["+Content-Type=application/json", "+x-lang="]
    );
    assert!(request.environments.is_empty());
    let second = curl::prepare(&project.0, path, CONTROLLER, 10, 1, &[]).unwrap();
    assert_eq!(second.request.url, "http://localhost:8080/v1/orders/new");
    assert!(curl::prepare(&project.0, path, CONTROLLER, 11, 0, &[]).is_err());

    let list = project.run(path, "list").request;
    assert_eq!(list.method, "GET");
    assert_eq!(fields(&list.params), ["+pageNo=", "-keyWord=", "-status="]);
    assert_eq!((list.body.as_str(), list.headers.len()), ("", 0));

    let any = project.run(path, "any");
    assert_eq!(any.request.method, "POST");
    assert_eq!(body(&any), json!(["string"]));
}

#[test]
fn fills_every_field_of_the_body() {
    let project = shop("body");
    let create = project.run("src/main/java/com/shop/api/OrderController.java", "create");
    let item = json!({ "sku_code": "string", "unitPrice": 1, "inner": { "weight": 1.0 } });
    assert_eq!(
        body(&create),
        json!({
            "trace_key": "string",
            "order_name": "string",
            "QTY": 1,
            "gift": true,
            "is_paid": true,
            "xlang": "string",
            "width": 1,
            "height_max": 1,
            "items": [item],
            "by_status": { "new": [item] },
            "payload": { "cardText": "string" },
            "status": "new",
            "item_array": [item],
            "price": null,
            "parent_order": null,
            "children": [],
            "ordered_at": "2026-01-01 00:00:00",
            "day": "2026-01-01",
            "coupon": "SALE\"10",
            "rate": 12.5
        })
    );
    // In the order of the code.
    assert!(
        create
            .request
            .body
            .starts_with("{\n  \"trace_key\": \"string\",\n  \"order_name\"")
    );
    assert_eq!(
        create.notes,
        ["Not in this project, so the fields are unknown: Money."]
    );
}

#[test]
fn takes_the_server_of_a_client_from_the_settings() {
    let client = "package a;\n@FeignClient(name = \"pay\", url = \"${api.pay-url}/pay\", path = \"/v2\")\ninterface PayClient {\n  @PostMapping(\"/cards/{id}\")\n  Card add(@PathVariable Long id, CardRequest request);\n  @GetMapping(value = \"/cards\", headers = \"x-app=shop\")\n  Card list(@SpringQueryMap CardFilter filter);\n}\nrecord CardRequest(String cardNo, boolean isMain) {}\nclass CardFilter { private String cardNo; }\n";
    let project = Project::new(
        "feign",
        &[
            ("common/src/main/java/a/PayClient.java", client),
            (
                "api/src/main/resources/application.yml",
                "# settings\nspring:\n  jackson:\n    property-naming-strategy: SNAKE_CASE\nhost: ${PAY_HOST:${host.fallback:http://localhost:9000}}\napi:\n  payUrl: ${host}\n  text: |\n    payUrl: wrong\n---\nspring:\n  config:\n    activate:\n      on-profile: \"qa | qa2\"\nhost: http://qa.test/ # tests\n",
            ),
            (
                "api/src/main/resources/application-live.yml",
                "host: 'https://live.test'\n",
            ),
            (
                "api/src/main/resources/application-dev.yml",
                "host: \"http://dev.test\"\n",
            ),
            (
                "api/src/test/resources/application-unit.yml",
                "host: http://unit.test\n",
            ),
            (
                "batch/src/main/resources/application.properties",
                "api.pay-url=http://localhost:9000\n",
            ),
            (
                "batch/src/main/resources/application-dev.properties",
                "api.pay-url = \\\n  http://batch.dev.test\n",
            ),
        ],
    );
    let add = project.run("common/src/main/java/a/PayClient.java", "add");
    assert_eq!(
        environments(&add),
        [
            "default http://localhost:9000/pay",
            "dev · api http://dev.test/pay",
            "dev · batch http://batch.dev.test/pay",
            "qa http://qa.test//pay",
            "qa2 http://qa.test//pay",
            "live https://live.test/pay",
        ]
    );
    assert_eq!(add.request.environment.as_deref(), Some("default"));
    assert_eq!(add.request.url, "http://localhost:9000/pay/v2/cards/{id}");
    // The settings of the application say how names are written, and a record keeps its `is`.
    assert_eq!(body(&add), json!({ "card_no": "string", "is_main": true }));
    let list = project
        .run("common/src/main/java/a/PayClient.java", "list")
        .request;
    assert_eq!(fields(&list.params), ["-cardNo="]);
    assert_eq!(fields(&list.headers), ["+x-app=shop"]);
}

#[test]
fn says_when_the_server_of_a_client_is_not_known() {
    let project = Project::new(
        "unknown",
        &[(
            "src/A.java",
            "@FeignClient(name = \"a\", url = \"${a.url}\")\ninterface A {\n  @GetMapping(\"/x\") void one();\n}\n@FeignClient(\"stock\")\ninterface B {\n  @GetMapping(\"/x\") void two();\n}\n@HttpExchange(\"https://c.test/api\")\ninterface C {\n  @GetExchange(\"/x\") void three();\n}\ninterface D {\n  @PostExchange(\"/x\") void four();\n}\n",
        )],
    );
    let url = |name| project.run("src/A.java", name).request.url;
    assert_eq!(url("one"), "${a.url}/x");
    assert_eq!(url("two"), "http://stock/x");
    assert_eq!(url("three"), "https://c.test/api/x");
    assert_eq!(url("four"), "http://localhost:8080/x");
    assert!(project.run("src/A.java", "one").notes[0].contains("${a.url}"));
    assert!(project.run("src/A.java", "four").notes[0].contains("which server"));
}

#[test]
fn reads_quarkus() {
    let project = Project::new(
        "quarkus",
        &[
            (
                "src/main/java/a/StockClient.java",
                "package a;\n@Path(\"/stock\")\n@RegisterRestClient(configKey = \"stock-api\")\n@ClientHeaderParam(name = \"caller\", value = \"shop\")\npublic interface StockClient {\n  @GET\n  @Path(\"{sku: \\\\d+}\")\n  @ClientHeaderParam(name = \"x-token\", value = \"{token}\")\n  Uni<Stock> one(@PathParam(\"sku\") String sku, @QueryParam(\"page\") @DefaultValue(\"1\") int page, @BeanParam Common common);\n  @Path(\"/add\") @POST\n  @Consumes(MediaType.APPLICATION_JSON)\n  Uni<Void> add(List<Stock> stocks);\n  @POST @Consumes(MediaType.APPLICATION_FORM_URLENCODED)\n  void form(@FormParam(\"a\") String a, @FormParam(\"b\") String b);\n}\nclass Common { @HeaderParam(\"x-nation\") String nation; @QueryParam(\"lang\") String lang; String other; }\n",
            ),
            (
                "src/main/java/a/PlainClient.java",
                "package a;\n@RegisterRestClient\npublic interface PlainClient {\n  @DELETE void gone();\n}\n",
            ),
            (
                "src/main/java/a/StockResource.java",
                "package a;\n@Path(\"admin\")\npublic class StockResource {\n  @PUT @Path(\"/stock\")\n  public Response put(@Valid Stock stock, @Context UriInfo info) { return null; }\n  void helper(@Path(\"x\") String x) { }\n  @GET public String all() { return \"\"; }\n}\n",
            ),
            (
                "src/main/java/a/Stock.java",
                "package a;\n@RegisterForReflection\npublic class Stock { public String skuCode; public long amount; }\n",
            ),
            (
                "src/main/resources/application.properties",
                "quarkus.http.root-path=/shop\nquarkus.rest-client.stock-api.url=http://localhost:7000/\n%dev.quarkus.rest-client.stock-api.url=http://dev.test\n%prod.quarkus.rest-client.stock-api.url=https://prod.test\na.PlainClient/mp-rest/url=http://plain.test\n",
            ),
        ],
    );
    let client = "src/main/java/a/StockClient.java";
    let one = project.run(client, "one");
    assert_eq!(
        environments(&one),
        [
            "default http://localhost:7000",
            "dev http://dev.test",
            "prod https://prod.test"
        ]
    );
    assert_eq!(one.request.url, "http://localhost:7000/stock/{sku}");
    assert_eq!(fields(&one.request.params), ["-page=1", "+lang="]);
    assert_eq!(fields(&one.request.headers), ["+caller=shop", "+x-nation="]);
    let add = project.run(client, "add");
    assert_eq!(add.request.url, "http://localhost:7000/stock/add");
    assert_eq!(body(&add), json!([{ "skuCode": "string", "amount": 1 }]));
    let form = project.run(client, "form").request;
    assert_eq!(form.body, "a=&b=");
    assert_eq!(
        fields(&form.headers),
        [
            "+Content-Type=application/x-www-form-urlencoded",
            "+caller=shop"
        ]
    );
    let gone = project
        .run("src/main/java/a/PlainClient.java", "gone")
        .request;
    assert_eq!(
        (gone.method.as_str(), gone.url.as_str()),
        ("DELETE", "http://plain.test")
    );

    let resource = "src/main/java/a/StockResource.java";
    let put = project.run(resource, "put");
    assert_eq!(put.request.url, "http://localhost:8080/shop/admin/stock");
    assert_eq!(body(&put), json!({ "skuCode": "string", "amount": 1 }));
    assert_eq!(
        project.run(resource, "all").request.url,
        "http://localhost:8080/shop/admin"
    );
}

#[test]
fn reads_kotlin() {
    let project = Project::new(
        "kotlin",
        &[
            (
                "src/main/kotlin/a/A.kt",
                "package a\n@FeignClient(name = \"a\", url = \"\\${a.url}\")\ninterface A {\n  @PostMapping(\"/x\")\n  fun add(@RequestParam(\"q\") q: String?, @RequestBody body: Add): Result\n}\n",
            ),
            (
                "src/main/kotlin/a/Add.kt",
                "package a\ndata class Add(\n  @field:JsonProperty(\"full_name\") val name: String,\n  val tags: List<String?>? = emptyList(),\n  val isMain: Boolean = true,\n  val kind: Kind = Kind.ONE\n) : Parent(name), Marker {\n  var note: String? = null\n  @JsonIgnore\n  var hidden: String = \"\"\n  val size: Int\n    get() = 1\n  fun total(): Int = 1\n  companion object { const val MAX = 1 }\n}\nenum class Kind { ONE, TWO }\nopen class Parent(val parentName: String)\n",
            ),
            (
                "src/main/resources/application.yaml",
                "\"%dev\":\n  a:\n    url: dev.test:80\n",
            ),
        ],
    );
    let add = project.run("src/main/kotlin/a/A.kt", "add");
    assert_eq!(environments(&add), ["dev http://dev.test:80"]);
    assert_eq!(fields(&add.request.params), ["+q="]);
    let mut expected = json!({
        "parentName": "string", "full_name": "string", "tags": ["string"], "isMain": true,
        "kind": "ONE", "note": "string"
    });
    expected["size"] = json!(1);
    assert_eq!(body(&add), expected);
}

#[test]
fn reads_constants_in_the_names_of_parameters() {
    let project = Project::new(
        "constants",
        &[
            (
                "src/main/java/a/A.java",
                "package a;\n@RestController\nclass A {\n  @GetMapping(\"/x\")\n  void one(@RequestHeader(HttpHeaders.AUTHORIZATION) String token, @RequestHeader(name = HttpHeaders.ACCEPT_LANGUAGE, required = false) String lang, @RequestParam(value = Names.PAGE, defaultValue = Names.FIRST) int page, @RequestHeader(Library.TRACE) String trace, @RequestParam(defaultValue = \"{}\") String filter) {}\n}\n",
            ),
            (
                "src/main/java/a/Names.java",
                "package a;\ninterface Names {\n  String PAGE = \"page_no\";\n  String FIRST = \"1\";\n}\n",
            ),
        ],
    );
    let one = project.run("src/main/java/a/A.java", "one");
    assert_eq!(
        fields(&one.request.headers),
        ["+Authorization=", "-Accept-Language=", "+trace="]
    );
    assert_eq!(fields(&one.request.params), ["-page_no=1", "-filter={}"]);
    assert_eq!(one.notes.len(), 1, "{:?}", one.notes);
    assert!(one.notes[0].contains("Library.TRACE"), "{:?}", one.notes);
}

#[test]
fn takes_paths_from_the_settings() {
    let project = Project::new(
        "paths",
        &[
            (
                "src/main/java/a/A.java",
                "package a;\n@RestController\n@RequestMapping(\"${api.prefix:/v1}/orders\")\nclass A {\n  @GetMapping(\"/{id:[0-9]{1,3}}\") void one() {}\n  @GetMapping(\"/${not.set}\") void two() {}\n}\n",
            ),
            (
                "src/main/java/a/B.java",
                "package a;\n@FeignClient(name = \"b\", url = \"${b.url}\", path = \"${b.path}\")\ninterface B {\n  @GetMapping(\"/x\") void three();\n}\n",
            ),
            (
                "src/main/resources/application.yml",
                "server:\n  servlet:\n    context-path: ${CONTEXT_PATH:/api}\n",
            ),
            (
                "src/main/resources/application-dev.yml",
                "b:\n  url: http://dev.test\n  path: /pay\n",
            ),
        ],
    );
    let run = |file: &str, name| project.run(&format!("src/main/java/a/{file}.java"), name);
    assert_eq!(
        run("A", "one").request.url,
        "http://localhost:8080/api/v1/orders/{id}"
    );
    assert!(run("A", "one").notes.is_empty());
    assert!(run("A", "two").notes[0].contains("${not.set}"));
    assert_eq!(run("B", "three").request.url, "http://dev.test/pay/x");
}

#[test]
fn keeps_production_last_and_headers_with_their_environment() {
    let project = Project::new(
        "headers",
        &[
            (
                "src/main/java/a/A.java",
                "package a;\n@RegisterRestClient(configKey = \"a\")\n@ClientHeaderParam(name = \"X-Api-Key\", value = \"${api.key}\")\n@ClientHeaderParam(name = \"X-App\", value = \"shop\")\ninterface A {\n  @GET void one();\n}\n",
            ),
            (
                "src/main/resources/application-prd.properties",
                "quarkus.rest-client.a.url=https://prd.test\napi.key=secret\n",
            ),
            (
                "src/main/resources/application-stg.properties",
                "quarkus.rest-client.a.url=http://stg.test\napi.key=stg\n",
            ),
            (
                "src/main/resources/application-uat.properties",
                "quarkus.rest-client.a.url=http://uat.test\n",
            ),
        ],
    );
    let one = project.run("src/main/java/a/A.java", "one");
    assert_eq!(
        environments(&one),
        [
            "stg http://stg.test",
            "uat http://uat.test",
            "prd https://prd.test"
        ]
    );
    assert_eq!(
        fields(&one.request.headers),
        ["+X-Api-Key=stg", "+X-App=shop"]
    );
    let headers: Vec<Vec<String>> = one
        .request
        .environments
        .iter()
        .map(|item| fields(&item.headers))
        .collect();
    assert_eq!(
        headers,
        [["+X-Api-Key=stg"], ["-X-Api-Key="], ["+X-Api-Key=secret"]]
    );
    assert!(one.notes[0].contains("X-Api-Key") && one.notes[0].contains("uat"));
}

#[test]
fn never_begins_with_production() {
    let client = "package a;\n@FeignClient(name = \"a\", url = \"${a.url}\")\ninterface A {\n  @GetMapping(value = \"/x\", headers = \"X-Key=${a.key}\") void one();\n}\n";
    let live = (
        "src/main/resources/application-prd.yml",
        "a:\n  url: https://prd.test\n  key: secret\n",
    );
    let project = Project::new("only-prd", &[("src/main/java/a/A.java", client), live]);
    let one = project.run("src/main/java/a/A.java", "one");
    assert_eq!(environments(&one), ["prd https://prd.test"]);
    assert_eq!(one.request.environment, None);
    // Something that has to be filled in, so that it cannot be sent as it is.
    assert_eq!(one.request.url, "{server}/x");
    assert_eq!(fields(&one.request.headers), ["-X-Key="]);
    assert_eq!(one.notes.len(), 1, "{:?}", one.notes);
    assert!(one.notes[0].contains("production"), "{:?}", one.notes);

    // What is set for all can be that of production, and is not what `local` uses.
    let project = Project::new(
        "local",
        &[
            ("src/main/java/a/A.java", client),
            (
                "src/main/resources/application.yml",
                "a:\n  url: https://shop.test\n",
            ),
            (
                "src/main/resources/application-local.yml",
                "a:\n  url: http://localhost:9000\n",
            ),
        ],
    );
    let one = project.run("src/main/java/a/A.java", "one");
    assert_eq!(one.request.environment.as_deref(), Some("local"));
    assert_eq!(one.request.url, "http://localhost:9000/x");
}

#[test]
fn a_path_can_be_another_in_each_environment() {
    let project = Project::new(
        "env-paths",
        &[
            (
                "src/main/java/a/A.java",
                "package a;\n@FeignClient(name = \"a\", url = \"${a.url}\")\ninterface A {\n  @GetMapping(\"${a.path}/{id}\") void one();\n  @GetMapping(\"/x/\") void two();\n}\n",
            ),
            (
                "src/main/resources/application-dev.yml",
                "a:\n  url: http://dev.test\n  path: /v1/pay\n",
            ),
            (
                "src/main/resources/application-stg.yml",
                "a:\n  url: http://stg.test\n  path: /v2/pay\n",
            ),
        ],
    );
    let one = project.run("src/main/java/a/A.java", "one").request;
    assert_eq!(one.url, "http://dev.test/v1/pay/{id}");
    let paths: Vec<_> = one
        .environments
        .iter()
        .map(|item| item.path.as_deref().unwrap())
        .collect();
    assert_eq!(paths, ["/v1/pay/{id}", "/v2/pay/{id}"]);
    let two = project.run("src/main/java/a/A.java", "two").request;
    // Spring tells `/x/` from `/x`.
    assert_eq!(two.url, "http://dev.test/x/");
    assert!(two.environments.iter().all(|item| item.path.is_none()));
}

#[test]
fn reads_settings_as_java_and_spring_do() {
    let project = Project::new(
        "settings",
        &[
            (
                "src/main/java/a/A.java",
                "package a;\n@FeignClient(name = \"a\", url = \"${a.url}\")\ninterface A {\n  @GetMapping(value = \"/x\", headers = \"X-Key=${a.key}\") void one();\n}\n@FeignClient(name = \"b\", url = \"${b.url}\")\ninterface B {\n  @GetMapping(\"/x\") void two();\n}\n",
            ),
            (
                "src/main/resources/application-dev.properties",
                "a.url=http\\://dev.test\\:8080/api\n! note\na.key = \\u0061\\=b\\\\c\n",
            ),
            (
                "src/main/resources/application.yml",
                "b:\n  url: http://localhost:1\n---\nspring.config.activate.on-profile: \"!prod\"\nb:\n  url: http://test.test\n---\nspring.config.activate.on-profile: prod\nother: 1\n",
            ),
        ],
    );
    let one = project.run("src/main/java/a/A.java", "one");
    assert_eq!(environments(&one), ["dev http://dev.test:8080/api"]);
    assert_eq!(fields(&one.request.headers), ["+X-Key=a=b\\c"]);
    // What is not for production is no address of production.
    let two = project.run("src/main/java/a/A.java", "two");
    assert_eq!(
        environments(&two),
        ["default http://test.test", "dev http://test.test"]
    );
}

#[test]
fn reads_templates_of_kotlin() {
    let project = Project::new(
        "templates",
        &[
            (
                "src/main/kotlin/a/A.kt",
                "package a\n@RestController\n@RequestMapping(\"$BASE/users\")\nclass A {\n  @GetMapping(\"/${Paths.ONE}/{id}\")\n  fun one() {}\n  @PostMapping(\"$unknown/x\")\n  fun two() {}\n}\nconst val BASE = \"/api/$VERSION\"\nconst val VERSION = \"v1\"\n",
            ),
            (
                "src/main/kotlin/a/Paths.kt",
                "package a\nobject Paths {\n  const val ONE = \"one\"\n}\n",
            ),
        ],
    );
    let url = |name| project.run("src/main/kotlin/a/A.kt", name).request.url;
    assert_eq!(url("one"), "http://localhost:8080/api/v1/users/one/{id}");
    assert_eq!(url("two"), "http://localhost:8080/api/v1/users/{unknown}/x");
}

#[test]
fn writes_enums_as_their_json_value() {
    let project = Project::new(
        "enums",
        &[
            (
                "src/main/java/a/A.java",
                "package a;\n@RestController\nclass A {\n  @PostMapping(\"/x\") void one(@RequestBody Body body) {}\n}\nrecord Body(Lombok a, Own b, Getter c, Computed d, Plain e) {}\n@RequiredArgsConstructor\nenum Lombok { ACTIVE(1, \"A\"), GONE(2, \"G\"); private static final int MAX = 1; private final int order; @JsonValue private final String code; }\nenum Own { ONE(\"x\", 7); @JsonValue private final int id; private final String name; Own(String name, int number) { this.name = name; this.id = number; } }\nenum Getter { LOW(\"low\"); private final String text; Getter(String text) { this.text = text; } @JsonValue public String getText() { return text; } }\nenum Computed { RED; @JsonValue public String lower() { return name().toLowerCase(); } }\nenum Plain { @JsonProperty(\"p\") P, Q }\n",
            ),
            (
                "src/main/kotlin/a/B.kt",
                "package a\n@RestController\nclass B {\n  @PostMapping(\"/y\")\n  fun two(@RequestBody body: Two) {}\n}\ndata class Two(val kind: Kind)\nenum class Kind(@get:JsonValue val code: String) { ONE(\"1st\"), TWO(\"2nd\") }\n",
            ),
        ],
    );
    let one = project.run("src/main/java/a/A.java", "one");
    assert_eq!(
        body(&one),
        json!({ "a": "A", "b": 7, "c": "low", "d": "RED", "e": "p" })
    );
    assert_eq!(one.notes.len(), 1, "{:?}", one.notes);
    assert!(one.notes[0].contains("Computed"), "{:?}", one.notes);
    let two = project.run("src/main/kotlin/a/B.kt", "two");
    assert_eq!(body(&two), json!({ "kind": "1st" }));
}

#[test]
fn leaves_the_annotations_of_retrofit_alone() {
    let source =
        "interface Users {\n  @GET(\"users/{id}\") Call<User> get(@Path(\"id\") long id);\n}\n";
    let project = Project::new("retrofit", &[("src/Users.java", source)]);
    assert_eq!(curl::run_points(&project.0, "src/Users.java", source), []);
}

#[test]
fn stops_at_types_that_refer_to_each_other() {
    let mut files = vec![(
        "src/A.java".to_owned(),
        "class A {\n  @PostMapping(\"/x\") void add(@RequestBody E0 e) {}\n}\n".to_owned(),
    )];
    for own in 0..9 {
        let others = (0..9).filter(|other| *other != own);
        let fields: String = others
            .map(|other| format!("  E{other} f{other};\n"))
            .collect();
        files.push((
            format!("src/E{own}.java"),
            format!("class E{own} {{\n{fields}}}\n"),
        ));
    }
    let files: Vec<_> = files
        .iter()
        .map(|(a, b)| (a.as_str(), b.as_str()))
        .collect();
    let project = Project::new("circles", &files);
    let add = project.run("src/A.java", "add");
    assert!(
        add.request.body.len() < 300_000,
        "{}",
        add.request.body.len()
    );
    let body = body(&add);
    // All fields are filled equally deep, not only the first ones.
    for other in 1..9 {
        assert!(body[format!("f{other}")].is_object());
    }
    assert!(add.notes[0].contains("too many types"), "{:?}", add.notes);
}

#[test]
fn shows_all_of_a_wide_body() {
    let wide = |name: &str, kind: &str| {
        let fields: String = (0..18).map(|at| format!("  {kind} f{at};\n")).collect();
        format!("class {name} {{\n{fields}}}\n")
    };
    let project = Project::new(
        "wide",
        &[
            (
                "src/A.java",
                "class A {\n  @PostMapping(\"/x\") void add(@RequestBody Top e) {}\n}\n",
            ),
            ("src/Top.java", &wide("Top", "Middle")),
            ("src/Middle.java", &wide("Middle", "Low")),
            ("src/Low.java", "class Low { int last; }\n"),
        ],
    );
    let add = project.run("src/A.java", "add");
    assert!(add.notes.is_empty(), "{:?}", add.notes);
    assert_eq!(body(&add)["f17"]["f17"], json!({ "last": 1 }));
}

// ---------- sending ----------

/// Answers one request with `answer`, and gives back what it was sent.
fn server(answer: Vec<u8>) -> (String, thread::JoinHandle<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let handle = thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_millis(300)))
            .unwrap();
        let (mut got, mut buffer) = (Vec::new(), [0; 65536]);
        while let Ok(length @ 1..) = stream.read(&mut buffer) {
            got.extend(&buffer[..length]);
        }
        // The other side hangs up when it has enough.
        let _ = stream.write_all(&answer);
        String::from_utf8(got).unwrap()
    });
    (url, handle)
}

fn outgoing(method: &str, url: String, headers: &[(&str, &str)], body: &str) -> Outgoing {
    Outgoing {
        method: method.to_owned(),
        url,
        headers: headers
            .iter()
            .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
            .collect(),
        body: body.to_owned(),
    }
}

#[test]
fn sends_a_request_as_it_is_written() {
    let (url, sent) = server(
        "HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 404 Not Found\r\nX-Trace: a:b\r\nContent-Length: 11\r\n\r\n{\"a\":\"ế\"}"
            .as_bytes()
            .to_vec(),
    );
    let body = "@/etc/hosts\n{\"a\": \"\\n \\\\ é\"}\t\r\n";
    let headers = [
        ("x-lang", "vi \"x\" \\"),
        ("x-empty", ""),
        ("Content-Type", "text/plain"),
    ];
    let answer = Requests::default()
        .send(
            "a",
            &outgoing(
                "POST",
                format!("{url}/a/%7Bb%7D?ids[]=1&q={{x}}"),
                &headers,
                body,
            ),
        )
        .unwrap();
    let sent = sent.join().unwrap();
    assert!(
        sent.starts_with("POST /a/%7Bb%7D?ids[]=1&q={x} HTTP/1.1\r\n"),
        "{sent}"
    );
    assert!(sent.contains("\r\nx-lang: vi \"x\" \\\r\n"), "{sent}");
    assert!(sent.contains("\r\nx-empty:\r\n"), "{sent}");
    assert!(sent.contains("\r\nContent-Type: text/plain\r\n"), "{sent}");
    assert!(!sent.contains("Expect"), "{sent}");
    assert!(sent.ends_with(&format!("\r\n\r\n{body}")), "{sent}");
    assert_eq!((answer.status, answer.reason.as_str()), (404, "Not Found"));
    assert_eq!(answer.headers[0], ("X-Trace".to_owned(), "a:b".to_owned()));
    assert_eq!((answer.body.as_str(), answer.size), ("{\"a\":\"ế\"}", 11));
    assert!(!answer.binary && !answer.truncated);
}

#[test]
fn reads_an_answer_in_its_own_letters() {
    let mut bytes =
        b"HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=\"EUC-KR\"\r\nContent-Length: 4\r\n\r\n"
            .to_vec();
    bytes.extend([0xc7, 0xd1, 0xb1, 0xdb]);
    let (url, _sent) = server(bytes);
    let answer = Requests::default()
        .send("a", &outgoing("GET", url, &[], ""))
        .unwrap();
    assert_eq!((answer.body.as_str(), answer.size), ("한글", 4));
}

#[test]
fn refuses_what_cannot_be_sent() {
    let requests = Requests::default();
    let refused = |method, url: &str, headers: &[(&str, &str)]| {
        requests
            .send("a", &outgoing(method, url.to_owned(), headers, ""))
            .unwrap_err()
    };
    refused("GET", "file:///etc/hosts", &[]);
    refused("GET\"\noutput = \"x", "http://localhost", &[]);
    refused("GET", "http://localhost", &[("@/etc/hosts", "")]);
    refused("GET", "http://localhost", &[("a", "b\r\nc: d")]);
    let error = refused("GET", "http://127.0.0.1:1/", &[]);
    assert!(error.contains("127.0.0.1"), "{error}");
}

#[test]
fn limits_long_answers_and_leaves_out_binary_ones() {
    let head = "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n\r\n";
    let (url, _sent) = server([head.as_bytes(), &vec![b'x'; 8 * 1024 * 1024]].concat());
    let long = Requests::default()
        .send("a", &outgoing("GET", url, &[], ""))
        .unwrap();
    assert_eq!((long.status, long.truncated), (200, true));
    assert_eq!(long.body.len(), 5 * 1024 * 1024);
    // Only a little too long.
    let (url, _sent) = server([head.as_bytes(), &vec![b'x'; 5 * 1024 * 1024 + 10]].concat());
    let long = Requests::default()
        .send("a", &outgoing("GET", url, &[], ""))
        .unwrap();
    assert_eq!((long.truncated, long.body.len()), (true, 5 * 1024 * 1024));
    let (url, _sent) = server([head.as_bytes(), &[0, 1, 2]].concat());
    let binary = Requests::default()
        .send("a", &outgoing("GET", url, &[], ""))
        .unwrap();
    assert_eq!(
        (binary.binary, binary.body.as_str(), binary.size),
        (true, "", 3)
    );
}

#[test]
fn head_has_no_body_and_a_request_can_be_stopped() {
    let (url, sent) = server(b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\n".to_vec());
    let requests = Arc::new(Requests::default());
    let head = requests
        .send("a", &outgoing("HEAD", url, &[], "x"))
        .unwrap();
    assert!(sent.join().unwrap().starts_with("HEAD / "));
    assert_eq!((head.status, head.size), (200, 0));

    // It accepts, but never answers.
    let silent = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", silent.local_addr().unwrap());
    let sender = requests.clone();
    let waiting = thread::spawn(move || sender.send("b", &outgoing("GET", url, &[], "")));
    let _open = silent.accept().unwrap();
    requests.stop("other");
    thread::sleep(Duration::from_millis(100));
    assert!(!waiting.is_finished());
    requests.stop("b");
    assert_eq!(
        waiting.join().unwrap().unwrap_err(),
        "The request was stopped."
    );
}

// ---------- back to the code ----------

#[test]
fn finds_the_method_of_a_request_again() {
    let code = r#"@RequestMapping("/a")
class Outer {
    @GetMapping("/{id:[0-9]+}")
    Order find(@PathVariable Long id) { return null; }

    @GetMapping("/all")
    List<Order> find() { return null; }

    @RequestMapping("/in")
    static class Inner {
        @GetMapping
        Order find() { return null; }
    }

    @PostMapping("/last")
    void last() {}
}
"#;
    let project = Project::new("place", &[("Outer.java", code)]);
    let places: Vec<_> = curl::run_points(&project.0, "Outer.java", code)
        .iter()
        .map(|point| {
            let made = curl::prepare(&project.0, "Outer.java", code, point.line, 0, &[]).unwrap();
            assert!(made.request.source.is_none());
            made.place
        })
        .collect();
    let names: Vec<_> = places
        .iter()
        .map(|place| format!("{}.{} {}", place.class, place.function, place.url))
        .collect();
    assert_eq!(
        names,
        [
            "Outer.find /a/{id}",
            "Outer.find /a/all",
            "Inner.find /in",
            "Outer.last /a/last"
        ]
    );
    let lines = |text: &str| -> Vec<Option<usize>> {
        let find = |place| curl::find_place(&project.0, place, text);
        places.iter().map(find).collect()
    };
    assert_eq!(lines(code), [Some(4), Some(7), Some(12), Some(16)]);
    // Moved down, with another path, and gone.
    let edited = format!("// new\n\n{code}")
        .replace("/last", "/final")
        .replace("class Inner", "class Other");
    assert_eq!(lines(&edited), [Some(6), Some(9), None, Some(18)]);
    // The other method of that name is not the one that is gone.
    let removed = code.replace("Order find(@PathVariable Long id) { return null; }", "");
    let removed = removed.replace("    @GetMapping(\"/{id:[0-9]+}\")\n", "");
    assert_eq!(lines(&removed)[..2], [None, Some(6)]);
    // Another path and other spaces, but the same parameters.
    let edited = code.replace("/{id:[0-9]+}", "/one/{id}").replace(
        "(@PathVariable Long id)",
        "(\n        @PathVariable  Long id)",
    );
    assert_eq!(lines(&edited)[..2], [Some(4), Some(8)]);
}

// ---------- keeping ----------

#[test]
fn imports_all_of_a_file_or_nothing() {
    let repository = Repository::in_memory().unwrap();
    let request = json!({
        "method": "GET", "url": "http://localhost", "variables": {}, "params": [],
        "headers": [], "body": "", "environments": [], "environment": null
    });
    let file = |name: &str| -> Vec<ImportFolder> {
        serde_json::from_value(json!([{
            "name": "Shop",
            "requests": [{ "name": "List", "request": request }],
            "folders": [{
                "name": "Orders", "folders": [],
                "requests": [{ "name": name, "request": request }]
            }]
        }]))
        .unwrap()
    };
    assert!(repository.import_curl(&file(" ")).is_err());
    let nothing = repository.list_curl().unwrap();
    assert!(nothing.folders.is_empty() && nothing.requests.is_empty());

    repository.import_curl(&file("Create")).unwrap();
    let saved = repository.list_curl().unwrap();
    let [orders, shop] = &saved.folders[..] else {
        panic!("{:?}", saved.folders)
    };
    assert_eq!(
        (orders.parent_id, shop.parent_id, shop.name.as_str()),
        (Some(shop.id), None, "Shop")
    );
    let places: Vec<_> = saved
        .requests
        .iter()
        .map(|item| (item.name.as_str(), item.folder_id))
        .collect();
    assert_eq!(
        places,
        [("Create", Some(orders.id)), ("List", Some(shop.id))]
    );
    // Kept before the code of requests was known.
    assert!(saved.requests[0].request.source.is_none());
}

fn samples(all: &[(&str, &str)]) -> Vec<Sample> {
    all.iter()
        .map(|(name, value)| Sample {
            name: (*name).to_owned(),
            value: (*value).to_owned(),
        })
        .collect()
}

#[test]
fn fills_in_the_samples_of_the_user() {
    let project = Project::new(
        "samples",
        &[
            (
                "src/main/java/a/A.java",
                "package a;\n@RestController\n@RequestMapping(\"/users/{userId}\")\npublic class A {\n  @PostMapping(\"/orders/{other}\")\n  void one(@PathVariable Long userId, @RequestParam(required = false) String memo, @RequestParam(defaultValue = \"20\") int size, @RequestParam String left, @RequestHeader(\"User-Id\") String user, @CookieValue(\"sid\") String sid, @RequestBody Order order) {}\n}\nclass Order { String memo; int size; boolean gift; List<Long> ids; List<Item> items; Money price; String left; }\nclass Item { String userId; long amount; }\n",
            ),
            (
                "src/main/java/a/F.java",
                "package a;\n@Path(\"/f\")\npublic class F {\n  @POST @Consumes(MediaType.APPLICATION_FORM_URLENCODED)\n  void form(@FormParam(\"memo\") String memo, @FormParam(\"b\") String b) {}\n}\n",
            ),
        ],
    );
    let mine = samples(&[
        ("user_id", "42"),
        ("MEMO", "a \"b\"&"),
        ("size", "50"),
        ("gift", "perhaps"),
        ("ids", "7"),
        ("price", "{\"won\": 1}"),
        ("left", ""),
        ("sid", "s"),
        ("amount", "12345678901234567890"),
    ]);
    let one = project.run_with("src/main/java/a/A.java", "one", &mine);
    let request = &one.request;
    assert_eq!(
        request.url,
        "http://localhost:8080/users/{userId}/orders/{other}"
    );
    let variables: Vec<_> = request.variables.iter().collect();
    assert_eq!(variables, [(&"userId".to_owned(), &"42".to_owned())]);
    // An empty one fills in nothing.
    assert_eq!(
        fields(&request.params),
        ["+memo=a \"b\"&", "+size=50", "+left="]
    );
    assert_eq!(
        fields(&request.headers),
        [
            "+Content-Type=application/json",
            "+User-Id=42",
            "+Cookie=sid=s"
        ]
    );
    // What does not fit the type of a field leaves its example.
    assert_eq!(
        body(&one),
        json!({
            "memo": "a \"b\"&",
            "size": 50,
            "gift": true,
            "ids": [7],
            "items": [{ "userId": "42", "amount": 12_345_678_901_234_567_890_u64 }],
            "price": { "won": 1 },
            "left": "string"
        })
    );
    let form = project.run_with("src/main/java/a/F.java", "form", &mine);
    assert_eq!(form.request.body, "memo=a+%22b%22%26&b=");
}

#[test]
fn samples_do_not_replace_what_the_settings_say() {
    let project = Project::new(
        "samples-client",
        &[
            (
                "src/main/java/a/A.java",
                "package a;\n@FeignClient(name = \"a\", url = \"${a.url}\")\ninterface A {\n  @GetMapping(value = \"/x\", headers = {\"X-Key=${a.key}\", \"X-Open=${a.open}\", \"X-App=shop\"}) void one();\n}\n",
            ),
            (
                "src/main/resources/application-prd.yml",
                "a:\n  url: https://prd.test\n  key: secret\n",
            ),
        ],
    );
    let mine = samples(&[
        ("server", "https://prd.test"),
        ("X-Key", "mine"),
        ("X-Open", "mine"),
        ("X-App", "mine"),
    ]);
    let one = project.run_with("src/main/java/a/A.java", "one", &mine);
    // It still waits for the environment to be chosen.
    assert_eq!(one.request.url, "{server}/x");
    assert!(one.request.variables.is_empty());
    assert_eq!(
        fields(&one.request.headers),
        ["-X-Key=", "+X-Open=mine", "+X-App=shop"]
    );
    assert_eq!(one.notes.len(), 1, "{:?}", one.notes);
}

#[test]
fn keeps_samples_with_one_for_each_name() {
    let repository = Repository::in_memory().unwrap();
    assert!(repository.curl_samples().unwrap().is_empty());
    let mine = samples(&[("userId", "42"), ("memo", "")]);
    repository.save_curl_samples(&mine).unwrap();
    assert_eq!(repository.curl_samples().unwrap(), mine);

    let same = samples(&[("userId", "1"), ("USER_ID", "2")]);
    let error = repository.save_curl_samples(&same).unwrap_err();
    assert_eq!(error, "“userId” and “USER_ID” are the same name");
    assert!(
        repository
            .save_curl_samples(&samples(&[(" ", "1")]))
            .is_err()
    );
    assert_eq!(repository.curl_samples().unwrap(), mine);

    repository.save_curl_samples(&mine[1..]).unwrap();
    assert_eq!(repository.curl_samples().unwrap(), mine[1..]);
}

#[test]
fn keeps_the_last_requests_that_were_sent() {
    let repository = Repository::in_memory().unwrap();
    let send = |second: usize, status| {
        let input = SentInput {
            name: "Orders".to_owned(),
            sent_at: format!("2026-12-28T09:{:02}:{:02}.000Z", second / 60, second % 60),
            request: CurlRequest {
                method: "POST".to_owned(),
                url: "http://localhost/{id}".to_owned(),
                body: second.to_string(),
                ..Default::default()
            },
        };
        let url = format!("http://localhost/{second}");
        let id = repository.add_curl_history(&input, &url).unwrap();
        if let Some(status) = status {
            repository.set_curl_history_status(id, status).unwrap();
        }
    };
    let urls = || -> Vec<String> {
        let sent = repository.list_curl_history().unwrap();
        sent.into_iter().map(|item| item.url).collect()
    };
    send(2, Some(200));
    // It was sent before the other one, but its answer took longer.
    send(1, None);
    assert_eq!(urls(), ["http://localhost/2", "http://localhost/1"]);

    let sent = repository.list_curl_history().unwrap();
    assert_eq!(
        (sent[0].method.as_str(), sent[0].status, sent[1].status),
        ("POST", Some(200), None)
    );
    let request = repository.read_curl_history(sent[1].id).unwrap();
    assert_eq!(
        (request.url.as_str(), request.body.as_str()),
        ("http://localhost/{id}", "1")
    );

    repository.delete_curl_history(Some(sent[1].id)).unwrap();
    assert_eq!(urls(), ["http://localhost/2"]);
    assert!(repository.read_curl_history(sent[1].id).is_err());

    (3..=503).for_each(|second| send(second, Some(200)));
    let left = urls();
    assert_eq!(
        (left.len(), left[499].as_str()),
        (500, "http://localhost/4")
    );

    let newest = repository.list_curl_history().unwrap()[0].id;
    repository.delete_curl_history(None).unwrap();
    assert!(urls().is_empty());
    // A tab can still be open for one that is gone.
    send(1, None);
    assert!(repository.list_curl_history().unwrap()[0].id > newest);
}

#[test]
fn keeps_requests_in_nested_folders() {
    let repository = Repository::in_memory().unwrap();
    let folder = |id, name: &str, parent_id| {
        repository.save_curl_folder(&FolderInput {
            id,
            parent_id,
            name: name.to_owned(),
        })
    };
    let shop = folder(None, " Shop ", None).unwrap();
    let orders = folder(None, "Orders", Some(shop)).unwrap();
    let deep = folder(None, "Deep", Some(orders)).unwrap();
    assert!(folder(None, " ", None).is_err());
    assert!(folder(Some(shop), "Shop", Some(shop)).is_err());
    assert!(folder(Some(shop), "Shop", Some(deep)).is_err());
    assert!(folder(Some(99), "Gone", None).is_err());

    let mut saved = SavedRequest {
        id: None,
        folder_id: Some(orders),
        name: "Create".to_owned(),
        request: CurlRequest {
            method: "POST".to_owned(),
            url: "http://localhost/{id}".to_owned(),
            ..Default::default()
        },
    };
    saved.id = Some(repository.save_curl_request(&saved).unwrap());
    saved.request.body = "{}".to_owned();
    repository.save_curl_request(&saved).unwrap();
    assert_eq!(repository.list_curl().unwrap().requests, [saved.clone()]);

    // What is in a folder moves up when the folder goes.
    repository.delete_curl_folder(orders).unwrap();
    let left = repository.list_curl().unwrap();
    let names: Vec<_> = left
        .folders
        .iter()
        .map(|folder| (folder.name.as_str(), folder.parent_id))
        .collect();
    assert_eq!(names, [("Deep", Some(shop)), ("Shop", None)]);
    assert_eq!(left.requests[0].folder_id, Some(shop));
    folder(Some(deep), "Deep", None).unwrap();

    repository.delete_curl_request(saved.id.unwrap()).unwrap();
    assert!(repository.list_curl().unwrap().requests.is_empty());
    assert!(repository.save_curl_request(&saved).is_err());
}
