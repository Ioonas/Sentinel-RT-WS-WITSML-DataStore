"""Códigos de retorno WITSML 1.4.1 y sus mensajes base.

Fuente normativa: WITSML STORE API v1.4.1, Apéndice A (Defined Return Values).
``WMLS_GetBaseMsg`` devuelve exactamente estos textos.
"""

from __future__ import annotations

from enum import IntEnum


class WmlsCode(IntEnum):
    SUCCESS = 1
    PARTIAL_SUCCESS = 2
    SUCCESS_WITH_WARNINGS = 1001
    PARTIAL_SUCCESS_WITH_WARNINGS = 1002

    MISSING_PLURAL_ROOT = -401
    INVALID_MAX_RETURN_NODES = -402
    MISSING_WITSML_NAMESPACE = -403
    INVALID_CLIENT_SCHEMA_VERSION = -404
    DUPLICATE_OBJECT = -405
    MISSING_PARENTAGE_UID = -406
    MISSING_WMLTYPE = -407
    MISSING_INPUT_TEMPLATE = -408
    INPUT_TEMPLATE_NONCONFORMING = -409
    EMPTY_ELEMENT_NONCONFORMING = -410
    PARAMETERS_NOT_ENCODED = -411
    INPUT_OBJECT_NOT_COMPLIANT = -412
    OBJECT_NOT_SUPPORTED = -413
    INSUFFICIENT_RIGHTS = -414
    MISSING_UID = -415
    EMPTY_UID = -416
    EMPTY_UOM = -417
    MISSING_ELEMENT_UID_FOR_DELETE = -418
    EMPTY_NON_RECURRING = -419
    EMPTY_MANDATORY_NODE = -420
    MUST_RETAIN_RECURRING = -421
    INVALID_RETURN_VALUE = -422
    DATA_VERSION_NOT_SUPPORTED = -423
    MISSING_DATA_VERSION = -424
    INVALID_OPTION_FOR_GROWING_ONLY = -425
    COMPRESSED_INPUT_NONCONFORMING = -426
    INVALID_OPTIONS_COMBINATION = -427
    INVALID_MINIMUM_QUERY = -428
    RECURRING_LOG_DATA = -429
    DATA_ITEM_NOT_SUPPORTED = -430
    DATA_OBJECT_ITEM_NOT_SUPPORTED = -431
    NOT_BOTTOM_LEVEL = -432
    OBJECT_NOT_EXIST = -433
    MISSING_COLUMN_IDENTIFIERS = -434
    INDEX_RANGE_SPECIFIED = -436
    COLUMN_IDENTIFIER_SPECIFIED = -437
    RECURRING_ITEMS_INCONSISTENT = -438
    RECURRING_ITEMS_EMPTY = -439
    KEYWORD_NOT_SUPPORTED_BY_FUNCTION = -440
    INVALID_KEYWORD_VALUE = -441
    KEYWORD_NOT_SUPPORTED_BY_SERVER = -442
    INVALID_UOM = -443
    MULTIPLE_OBJECTS = -444
    EMPTY_NEW_ELEMENTS = -445
    MISSING_MEASURE_FOR_UOM = -446
    DUPLICATE_COLUMN_IDENTIFIERS = -447
    MISSING_ELEMENT_UID_FOR_UPDATE = -448
    INDEX_CURVE_NOT_FOUND = -449
    MNEMONICS_NOT_UNIQUE = -450
    MISSING_UNIT_LIST = -451
    UNIT_LIST_NOT_MATCH = -452
    MISSING_UNIT_FOR_MEASURE = -453
    INDEX_UOM_NOT_SAME = -454
    WELL_DATUM_NOT_SAME = -455
    MAX_DATA_EXCEEDED = -456
    INDEX_NOT_FIRST = -457
    MIXED_STRUCTURAL_INDICES = -458
    BAD_COLUMN_IDENTIFIER = -459
    COLUMN_IDENTIFIERS_NOT_SAME = -460
    MISSING_MNEMONIC = -461
    MISSING_MNEMONIC_LIST = -462
    NODES_WITH_SAME_INDEX = -463
    CHILD_UID_NOT_UNIQUE = -464
    API_VERSION_NOT_MATCH = -465
    CAPABILITIES_NONCONFORMING = -466
    API_VERSION_NOT_SUPPORTED = -467
    MISSING_DATA_SCHEMA_VERSION = -468
    QUERY_TEMPLATE_NONCONFORMING = -469
    QUERY_NOT_SUPPORTED = -470
    MISSING_CLIENT_USER_AGENT = -472
    SCHEMA_VERSION_NOT_MATCH = -473
    NODE_INDEX_NOT_SPECIFIED = -474
    MISSING_GROWING_SUBSET = -475
    INVALID_OPTION_FOR_CHANGELOG = -476
    MISSING_COLUMN_DESCRIPTION_OR_DATA = -477
    INCORRECT_CASE_PARENT_UID = -478
    CANNOT_DECOMPRESS_QUERY = -479
    ADDING_UPDATING_CURVE = -480
    MISSING_PARENT = -481
    DUPLICATE_MNEMONICS = -482
    UPDATE_TEMPLATE_NONCONFORMING = -483
    MISSING_REQUIRED_DATA = -484
    POLLING_TOO_FAST = -485
    OBJECT_TYPES_DONT_MATCH = -486
    OBJECT_TYPE_NOT_SUPPORTED = -487

    ERROR_ADDING = -1001
    ERROR_READING = -1002
    ERROR_UPDATING = -1003
    ERROR_DELETING = -1004
    TRANSACTION_TIMEOUT = -1005
    MAX_DOCUMENT_SIZE_EXCEEDED = -1006
    ERROR_REPLACING = -1007
    ERROR_DELETING_SIMPLE_CONTENT = -1021
    ROW_DATA_COUNT = -1051
    DELETING_INDEX_CURVE = -1052
    INVALID_COLUMN_INDEX = -1053
    INVALID_REQUEST_LATEST_VALUE = -1054
    INVALID_OPTION_FOR_MUDLOG = -1055
    # Códigos propietarios para condiciones sin valor definido en el Store API
    # 1.4.1.1 (Apéndice A permite valores menores que -1000).
    LOG_ROWS_OUT_OF_ORDER = -1056
    INVALID_INDEX_CURVE_TYPE = -1057
    INTERVAL_TOP_BELOW_BOTTOM = -1058
    LOG_WITHOUT_CURVES = -1059


BASE_MESSAGES: dict[int, str] = {
    WmlsCode.SUCCESS: "Function completed successfully.",
    WmlsCode.PARTIAL_SUCCESS: (
        "Partial success: Function completed successfully, but some growing "
        "data-object data-nodes were not returned."
    ),
    WmlsCode.SUCCESS_WITH_WARNINGS: "Function completed successfully with warnings.",
    WmlsCode.PARTIAL_SUCCESS_WITH_WARNINGS: (
        "Partial success: Function completed successfully with warnings, but some "
        "growing data-object data-nodes were not returned."
    ),
    WmlsCode.MISSING_PLURAL_ROOT: "The input template MUST contain a plural root element.",
    WmlsCode.INVALID_MAX_RETURN_NODES: (
        "The value of the OptionsIn keyword of 'maxReturnNodes' MUST be greater than zero."
    ),
    WmlsCode.MISSING_WITSML_NAMESPACE: (
        "A template must include a default namespace declaration for the WITSML namespace."
    ),
    WmlsCode.INVALID_CLIENT_SCHEMA_VERSION: (
        "In the value of the capClient schemaVersion, the oldest Data Schema Version "
        "must be listed first, followed by the next oldest, etc."
    ),
    WmlsCode.DUPLICATE_OBJECT: (
        "For WMLS_AddToStore, a data-object with the same type and unique identifier(s) "
        "must NOT already exist in the persistent store."
    ),
    WmlsCode.MISSING_PARENTAGE_UID: (
        "For WMLS_AddToStore, all parentage-pointers and lower level (child) uid values "
        "must be defined in the XMLin."
    ),
    WmlsCode.MISSING_WMLTYPE: "A non-empty value must be defined for WMLtypeIn.",
    WmlsCode.MISSING_INPUT_TEMPLATE: (
        "A non-empty value must be defined for the input template."
    ),
    WmlsCode.INPUT_TEMPLATE_NONCONFORMING: (
        "The input template must conform to the appropriate derived schema."
    ),
    WmlsCode.EMPTY_ELEMENT_NONCONFORMING: (
        "A template containing empty values must otherwise conform to the appropriate "
        "derived schema."
    ),
    WmlsCode.PARAMETERS_NOT_ENCODED: (
        "The OptionsIn parameter string must be encoded utilizing a subset of the "
        "encoding rules for HTML form content type application/x-www-form-urlencoded."
    ),
    WmlsCode.INPUT_OBJECT_NOT_COMPLIANT: (
        "The result of an add, update, or delete operation must be compliant with the "
        "derived write schema after performing a retrieval of the complete data-object."
    ),
    WmlsCode.OBJECT_NOT_SUPPORTED: (
        "The data-object must be supported by the server as defined in its capability "
        "data-object."
    ),
    WmlsCode.INSUFFICIENT_RIGHTS: (
        "In the server configuration for the site, the user must have rights to perform "
        "the requested operation on the data-object."
    ),
    WmlsCode.MISSING_UID: (
        "The input template must specify the unique identifiers of one data-object to "
        "be processed."
    ),
    WmlsCode.EMPTY_UID: (
        "For WMLS_DeleteFromStore, an empty uid attribute must not be specified."
    ),
    WmlsCode.EMPTY_UOM: (
        "For WMLS_DeleteFromStore, an empty uom attribute must not be specified."
    ),
    WmlsCode.INVALID_UOM: (
        "The value of the uom attribute is must match an 'annotation' attribute "
        "from the WITSML Units Dictionary XML file."
    ),
    WmlsCode.INVALID_RETURN_VALUE: (
        "For WMLS_GetBaseMsg, a non-empty value must be specified for ReturnValueIn."
    ),
    WmlsCode.DATA_VERSION_NOT_SUPPORTED: (
        "For WMLS_GetCap, the OptionsIn keyword 'dataVersion' must specify a Data Schema "
        "Version that is supported by the server as defined by WMLS_GetVersion."
    ),
    WmlsCode.MISSING_DATA_VERSION: (
        "For WMLS_GetCap, the OptionsIn keyword 'dataVersion' must be specified."
    ),
    WmlsCode.INVALID_OPTIONS_COMBINATION: (
        "The OptionsIn keyword 'requestObjectSelectionCapability' with a value "
        "other than 'none' must not be specified with any other OptionsIn keyword."
    ),
    WmlsCode.INVALID_MINIMUM_QUERY: (
        "If the OptionsIn keyword 'requestObjectSelectionCapability' is specified "
        "with a value other than 'none' then QueryIn must be the Minimum Query "
        "Template."
    ),
    WmlsCode.NOT_BOTTOM_LEVEL: (
        "If cascading deletes are not invoked, a client must only request deletion of "
        "bottom level data-objects such that all child data-objects are deleted before "
        "the parent is deleted."
    ),
    WmlsCode.OBJECT_NOT_EXIST: (
        "A data-object with the same type and unique identifier(s) must already exist in "
        "the persistent store."
    ),
    WmlsCode.INDEX_CURVE_NOT_FOUND: (
        "When updating data in a systematically growing data-object the indexCurve must "
        "be specified in the mnemonicList."
    ),
    WmlsCode.MAX_DATA_EXCEEDED: (
        "The client must not attempt to add or update more data than is allowed by the "
        "server's maxDataNodes and maxDataPoints values."
    ),
    WmlsCode.MISSING_UNIT_FOR_MEASURE: (
        "For WMLS_AddToStore and WMLS_UpdateInStore, the client must always specify "
        "the unit for all measure data."
    ),
    WmlsCode.API_VERSION_NOT_SUPPORTED: (
        "The server does not support the API Version provided by the client."
    ),
    WmlsCode.QUERY_NOT_SUPPORTED: "Query not supported.",
    WmlsCode.MISSING_PARENT: "Parent does not exist.",
    WmlsCode.ROW_DATA_COUNT: (
        "Number of data values per row does not match number of column-identifiers "
        "(mnemonics)."
    ),
    WmlsCode.INVALID_REQUEST_LATEST_VALUE: (
        "The value of the OptionsIn keyword of 'requestLatestValue' MUST be greater than "
        "zero and less than or equal to the MaxRequestLatestValue."
    ),
    WmlsCode.LOG_ROWS_OUT_OF_ORDER: (
        "Log data rows must be ordered by the index curve in the direction of the log."
    ),
    WmlsCode.INVALID_INDEX_CURVE_TYPE: (
        "The typeLogData of the index curve must be numeric for a depth or length "
        "index and date time for a time index."
    ),
    WmlsCode.INTERVAL_TOP_BELOW_BOTTOM: (
        "The mdTop of a mudLog parameter or geologyInterval must not be greater than "
        "its mdBottom."
    ),
    WmlsCode.LOG_WITHOUT_CURVES: (
        "A log that contains data rows must define its curves in logCurveInfo."
    ),
    WmlsCode.ERROR_ADDING: "Error adding data to data store.",
    WmlsCode.ERROR_READING: "Error reading data from data store.",
    WmlsCode.ERROR_UPDATING: "Error updating data in data store.",
    WmlsCode.ERROR_DELETING: "Error deleting data from data store.",
    WmlsCode.TRANSACTION_TIMEOUT: "Transaction timeout error.",
    WmlsCode.MAX_DOCUMENT_SIZE_EXCEEDED: "Max document size exceeded.",
    # Textos del Apéndice A de la Store API 1.4.1 (y de los códigos propietarios).
    WmlsCode.MISSING_ELEMENT_UID_FOR_DELETE: (
        'For WMLS_DeleteFromStore, if an element with a uid attribute in the schema is '
        'specified then it must also be specified with a value for its uid attribute.'
    ),
    WmlsCode.EMPTY_NON_RECURRING: (
        'For WMLS_DeleteFromStore, an empty non-recurring container-element with no '
        'unique identifier in the schema or an empty value for logData must not be '
        'specified.'
    ),
    WmlsCode.EMPTY_MANDATORY_NODE: (
        'For WMLS_DeleteFromStore, an empty node must not be specified for a non-'
        'recurring element or attribute that is mandatory in the write schema.'
    ),
    WmlsCode.MUST_RETAIN_RECURRING: (
        'For WMLS_DeleteFromStore, a recurring element that is mandatory in the write '
        'schema must retain at least one occurrence after the deletion.'
    ),
    WmlsCode.INVALID_OPTION_FOR_GROWING_ONLY: (
        "For WMLS_GetFromStore, the OptionsIn keyword 'returnElements' must not specify a"
        ' value of "header-only" or "data-only" for a non-growing data-object.'
    ),
    WmlsCode.COMPRESSED_INPUT_NONCONFORMING: (
        'The input template must conform to the appropriate derived schema after '
        'uncompressing the string.'
    ),
    WmlsCode.RECURRING_LOG_DATA: (
        'For WMLS_GetFromStore, the logData section must not recur when retrieving data.'
    ),
    WmlsCode.DATA_ITEM_NOT_SUPPORTED: (
        'A client must specify an item for data-item selection that the server supports.'
    ),
    WmlsCode.DATA_OBJECT_ITEM_NOT_SUPPORTED: (
        'A client must specify an item (element or attribute) for data-object selection '
        'that the server supports.'
    ),
    WmlsCode.MISSING_COLUMN_IDENTIFIERS: (
        'For updating systematically growing data, if data-nodes are specified then the '
        'column-identifiers (mnemonic) must be specified in the data-column-list.'
    ),
    WmlsCode.INDEX_RANGE_SPECIFIED: (
        'When an update adds a new column-identifier to a systematically growing data-'
        'object, a structural-range must not also be specified.'
    ),
    WmlsCode.COLUMN_IDENTIFIER_SPECIFIED: (
        'For WMLS_DeleteFromStore with a systematically growing data-object, a column-'
        'identifier must not be specified in the data-column-list (mnemonicList).'
    ),
    WmlsCode.RECURRING_ITEMS_INCONSISTENT: (
        'When multiple selection criteria is are included in a recurring element, the '
        'same selection items must exist in each recurring node.'
    ),
    WmlsCode.RECURRING_ITEMS_EMPTY: (
        'When multiple selection criteria is are included in a recurring pattern, an '
        'empty value must not be specified.'
    ),
    WmlsCode.KEYWORD_NOT_SUPPORTED_BY_FUNCTION: (
        'The OptionsIn value must be a recognized keyword for that function.'
    ),
    WmlsCode.INVALID_KEYWORD_VALUE: (
        'The value specified with an OptionsIn keyword must be a recognized value for '
        'that keyword.'
    ),
    WmlsCode.KEYWORD_NOT_SUPPORTED_BY_SERVER: (
        'A client must not specify an OptionsIn keyword that is not supported by the '
        'server.'
    ),
    WmlsCode.MULTIPLE_OBJECTS: 'The input template must not specify more than one data-object.',
    WmlsCode.EMPTY_NEW_ELEMENTS: (
        'For WMLS_UpdateInStore, new elements or attributes must not be empty.'
    ),
    WmlsCode.MISSING_MEASURE_FOR_UOM: (
        'For WMLS_UpdateInStore, a uom attribute must not be specified unless its '
        'corresponding value is specified.'
    ),
    WmlsCode.DUPLICATE_COLUMN_IDENTIFIERS: (
        'When adding or updating curves, column-identifiers must be unique.'
    ),
    WmlsCode.MISSING_ELEMENT_UID_FOR_UPDATE: (
        'For WMLS_UpdateInStore, if an element with a unique identifier in the schema is '
        'specified then the identifier value must also be specified.'
    ),
    WmlsCode.MNEMONICS_NOT_UNIQUE: (
        'When updating data in a systematically growing data-object, each mnemonic must '
        'occur only once in the mnemonicList.'
    ),
    WmlsCode.MISSING_UNIT_LIST: (
        'When updating data in a systematically growing data-object, the unitList must '
        'always be specified.'
    ),
    WmlsCode.UNIT_LIST_NOT_MATCH: (
        'When updating data in a systematically growing data-object, the unitList must be'
        ' populated with units that match the header.'
    ),
    WmlsCode.INDEX_UOM_NOT_SAME: (
        'For a particular WMLS_AddToStore call, a client must specify all growing data-'
        'object index data in the same unit of measure.'
    ),
    WmlsCode.WELL_DATUM_NOT_SAME: (
        'All datum elements or attributes for indexes in a growing data-object must '
        'implicitly or explicitly point to the same wellDatum when adding or updating '
        'data.'
    ),
    WmlsCode.INDEX_NOT_FIRST: (
        'If a column-identifier representing the index column is specified then it must '
        'be specified first in the data-column-list.'
    ),
    WmlsCode.MIXED_STRUCTURAL_INDICES: (
        'For growing data-objects, a combination of depth and date-time structural-range '
        'indices must not be specified.'
    ),
    WmlsCode.BAD_COLUMN_IDENTIFIER: (
        'For systematically growing data-objects, the column-identifier (mnemonic) values'
        ' must not contain one of the following special characters: single-quote, double-'
        'quote, less than, greater than, forward slash, backward slash, ampersand, comma.'
    ),
    WmlsCode.COLUMN_IDENTIFIERS_NOT_SAME: (
        'For getting systematically growing data-objects, if column-identifiers '
        '(mnemonics) are specified in both the header and data sections then the column-'
        'identifiers must be the same in the two sections.'
    ),
    WmlsCode.MISSING_MNEMONIC: (
        'For getting systematically growing data-objects, if a column-definition '
        '(logCurveInfo) section is specified then a mnemonic element must be specified.'
    ),
    WmlsCode.MISSING_MNEMONIC_LIST: (
        'For getting systematically growing data-objects, if a data-node (logData) '
        'section is specified then a mnemonicList element must be specified.'
    ),
    WmlsCode.NODES_WITH_SAME_INDEX: (
        'For updating systematically growing data, the update data must not contain '
        'multiple nodes with the same index.'
    ),
    WmlsCode.CHILD_UID_NOT_UNIQUE: (
        'Each lower level child uid value must be unique within the context of its '
        'nearest recurring parent node.'
    ),
    WmlsCode.API_VERSION_NOT_MATCH: (
        'The capClient apiVers value must match the API schema version.'
    ),
    WmlsCode.CAPABILITIES_NONCONFORMING: (
        'The CapabilitiesIn XML MUST conform to the API capClient schema.'
    ),
    WmlsCode.MISSING_DATA_SCHEMA_VERSION: (
        'A QueryIn template must include a version attribute in the plural data-object '
        'that defines the Data Schema Version of the data-object.'
    ),
    WmlsCode.QUERY_TEMPLATE_NONCONFORMING: (
        'The query template is does not conform to the data schema for this data-object.'
    ),
    WmlsCode.MISSING_CLIENT_USER_AGENT: (
        'The client product name and/or product version number are missing in the HTTP '
        'user-agent field. WITSML requires this information for each function call.'
    ),
    WmlsCode.SCHEMA_VERSION_NOT_MATCH: (
        'For the capClient object, the values of schemaVersion must match the version '
        'attribute used in the plural data-objects.'
    ),
    WmlsCode.NODE_INDEX_NOT_SPECIFIED: (
        'For growing data-objects in a query, if a node-index value is to be returned, '
        'then the client must explicitly specify it in the query (which is true for any '
        'element or attribute in a query).'
    ),
    WmlsCode.MISSING_GROWING_SUBSET: (
        'No subset of a growing data-object is specified. A query must specify a subset '
        'of one growing data-object per query, but multiple individual queries may be '
        'included inside the query plural data-object.'
    ),
    WmlsCode.INVALID_OPTION_FOR_CHANGELOG: (
        'For WMLS_GetFromStore: OptionsIn keyword returnsElements=latest-change-only can '
        'only be used for a changeLog object.'
    ),
    WmlsCode.MISSING_COLUMN_DESCRIPTION_OR_DATA: (
        'For getting systematically growing data-objects, both column-description and '
        'data sections must be specified.'
    ),
    WmlsCode.INCORRECT_CASE_PARENT_UID: 'Incorrect case on parent uid.',
    WmlsCode.CANNOT_DECOMPRESS_QUERY: 'Unable to decompress query.',
    WmlsCode.ADDING_UPDATING_CURVE: (
        'A new column cannot be added at the same time an existing column is being '
        'updated. (The index column does not count as being updated.).'
    ),
    WmlsCode.DUPLICATE_MNEMONICS: 'Duplicate mnemonics in a query are not allowed.',
    WmlsCode.UPDATE_TEMPLATE_NONCONFORMING: (
        'The XMLin document does not comply with the update schema.'
    ),
    WmlsCode.MISSING_REQUIRED_DATA: 'A mandatory write schema item is missing.',
    WmlsCode.POLLING_TOO_FAST: 'The client is polling too fast.',
    WmlsCode.OBJECT_TYPES_DONT_MATCH: (
        'In WMLS_AddToStore, the WMLtypeIn objectType must match the XMLin objectType. '
        'Currently, they do not match.'
    ),
    WmlsCode.OBJECT_TYPE_NOT_SUPPORTED: (
        'In WMLS_AddToStore, the objectType being added in WMLtypeIn must be an '
        'objectType supported by the server. The server does not support the object type '
        'trying to be added. 12. APPENDIX B: Server Object Selection Capability Templates'
        ' The values returned are RECOMMENDED to conform to the following based on the '
        'underlying type of.'
    ),
    WmlsCode.ERROR_REPLACING: 'Error replacing data in data store.',
    WmlsCode.ERROR_DELETING_SIMPLE_CONTENT: 'Error deleting simple content.',
    WmlsCode.DELETING_INDEX_CURVE: (
        'The index curve of a log cannot be deleted; delete the whole log instead.'
    ),
    WmlsCode.INVALID_COLUMN_INDEX: 'Invalid column index.',
    WmlsCode.INVALID_OPTION_FOR_MUDLOG: (
        'The OptionsIn keyword is only valid for a mudLog data-object.'
    ),
}


def base_message(code: int) -> str:
    return BASE_MESSAGES.get(code, "Unknown error code.")
